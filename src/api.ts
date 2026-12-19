import { InstanceStatus } from '@companion-module/base'
import type { TAGMCSInstance } from './main.js'
import { login } from './login.js'

import { BuildBaseUrl, fetchJson } from './utils.js'
import { ReportConnectionFailed, StartPolling, getState } from './polling.js'
import { scheduleCommand, DEFAULT_MIN_COMMAND_GAP_MS } from './scheduling.js'

export async function InitConnection(instance: TAGMCSInstance): Promise<void> {
	if (!instance.config.ip || !instance.config.port || !instance.config.username || !instance.config.password) {
		instance.updateStatus(InstanceStatus.BadConfig, 'Missing configuration: IP, port, username, or password')
		instance.log('error', 'Missing configuration: IP, port, username, or password')
		return
	}

	instance.updateStatus(InstanceStatus.Connecting)
	instance.failedPolls = undefined
	instance.baseUrl = BuildBaseUrl(instance.config)

	if (instance.config.verbose) {
		instance.log('debug', `Base URL set to ${instance.baseUrl}`)
	}

	try {
		await login(instance) // must succeed first
	} catch (err) {
		//if econnrefused, it is probably the wrong IP/Port or server is down
		ReportConnectionFailed(instance, 'Connection failed - check configuration', err)
	}
	if (!instance.failedPolls) {
		await getState(instance) // then pull initial snapshot
	}
	// Poll even when connecting failed: each retry logs in again until the MCS answers
	StartPolling(instance, instance.config.pollingRate || 5000)
}

export async function modifyLayout(
	instance: TAGMCSInstance,
	layoutUuid: string,
	tileNumber: Number,
	videoChannelUuid: string,
): Promise<void> {
	if (instance.config.verbose) {
		instance.log(
			'debug',
			`modifyLayout called with layoutUuid=${layoutUuid}, tileNumber=${tileNumber}, videoChannelUuid=${videoChannelUuid}`,
		)
	}

	let minGapMs = instance.config.queuedCommandDelay || DEFAULT_MIN_COMMAND_GAP_MS

	if (instance.config.useQueuedCommands == false) {
		minGapMs = 0
	}

	await scheduleCommand(
		instance,
		async () => {
			// Fetch the current layout configuration
			let layout = await getLayout(instance, layoutUuid)

			// throw rather than return, so whoever ran the action learns that nothing changed
			if (!layout) {
				throw new Error(`Cannot Modify Layout: Layout ${layoutUuid} not found`)
			}

			//get the layout label
			const layoutLabel = instance.layoutChoices.find((l) => l.id === layoutUuid)?.label || ''

			//get the channel label
			const channelLabel = instance.channelChoices.find((c) => c.id === videoChannelUuid)?.label || ''

			const next = JSON.parse(JSON.stringify(layout.data))

			next.tiles = next.tiles || []
			//find the tile object by doing a find in next.tiles for tile.index == tileNumber
			const tile = next.tiles.find((t: any) => t.index === tileNumber)
			if (!tile) {
				throw new Error(`Cannot Modify Layout: Tile Number ${tileNumber} not found in Layout "${layoutLabel}"`)
			}

			tile.channel = videoChannelUuid

			instance.log('info', `Modifying layout "${layoutLabel}" tile ${tileNumber} to video channel "${channelLabel}"`)

			// Update the layout in the API
			await fetchJson(instance as TAGMCSInstance, true, `layouts/config/${layoutUuid}`, 'PUT', next)
		},
		{ tag: 'modifyLayout', minGapMs: minGapMs },
	)
}

export async function setOutputStateOn(
	instance: TAGMCSInstance,
	outputUuid: string,
	deviceUuid: string,
): Promise<void> {
	if (instance.config.verbose) {
		instance.log('debug', `setOutputStateOn called with outputUuid=${outputUuid}, deviceUuid=${deviceUuid}`)
	}

	let minGapMs = instance.config.queuedCommandDelay || DEFAULT_MIN_COMMAND_GAP_MS

	if (instance.config.useQueuedCommands == false) {
		minGapMs = 0
	}

	await scheduleCommand(
		instance,
		async () => {
			// Fetch the current output configuration
			let current = await getOutput(instance, outputUuid)

			if (!current) {
				instance.log('error', `Cannot Set Device State: output ${outputUuid} not found`)
				return
			}

			const outputLabel = instance.outputChoices.find((o) => o.id === outputUuid)?.label || ''
			const deviceLabel = instance.deviceChoices.find((d) => d.id === deviceUuid)?.label || ''

			const body = {
				device: deviceUuid,
				output: outputUuid,
			}

			instance.log('info', `Setting Output "${outputLabel}" state to On using Device ${deviceLabel}`)

			// Update the output's state in the API
			await fetchJson(instance as TAGMCSInstance, true, `outputs/command/stream/enable`, 'POST', body)
		},
		{ tag: 'setDeviceStateOn', minGapMs: minGapMs },
	)
}

export async function setOutputStateOff(instance: TAGMCSInstance, outputUuid: string): Promise<void> {
	if (instance.config.verbose) {
		instance.log('debug', `setOutputStateOff called with outputUuid=${outputUuid}`)
	}

	let minGapMs = instance.config.queuedCommandDelay || DEFAULT_MIN_COMMAND_GAP_MS

	if (instance.config.useQueuedCommands == false) {
		minGapMs = 0
	}

	await scheduleCommand(
		instance,
		async () => {
			// Fetch the current output configuration
			let current = await getOutput(instance, outputUuid)

			if (!current) {
				instance.log('error', `Cannot Set Output State: output ${outputUuid} not found`)
				return
			}

			const outputLabel = instance.outputChoices.find((o) => o.id === outputUuid)?.label || ''

			//body is just output
			const body = {
				output: outputUuid,
			}

			instance.log('info', `Setting Output "${outputLabel}" state to Off`)

			// Update the output's state in the API
			// /outputs/command/stream/disable
			await fetchJson(instance as TAGMCSInstance, true, `outputs/command/stream/disable`, 'POST', body)
		},
		{ tag: 'setOutputStateOff', minGapMs: minGapMs },
	)
}

export async function applyLayout(instance: TAGMCSInstance, outputUuid: string, layoutUuid: string): Promise<void> {
	if (instance.config.verbose) {
		instance.log('debug', `applyLayout called with outputUuid=${outputUuid}, layoutUuid=${layoutUuid}`)
	}

	let minGapMs = instance.config.queuedCommandDelay || DEFAULT_MIN_COMMAND_GAP_MS

	if (instance.config.useQueuedCommands == false) {
		minGapMs = 0
	}

	await scheduleCommand(
		instance,
		async () => {
			let current = await getOutput(instance, outputUuid)

			if (!current) {
				throw new Error(`Cannot Apply Layout: output ${outputUuid} not found`)
			}

			const outputLabel = instance.outputChoices.find((o) => o.id === outputUuid)?.label || ''
			const layoutLabel = instance.layoutChoices.find((l) => l.id === layoutUuid)?.label || ''

			// Deep clone to avoid mutating cache
			const next = JSON.parse(JSON.stringify(current.data))
			next.input = next.input || {}
			next.input.layouts = [layoutUuid]

			instance.log('info', `Applying layout "${layoutLabel}" to output "${outputLabel}"`)

			// Update the output's layout in the API
			await fetchJson(instance as TAGMCSInstance, true, `outputs/config/${outputUuid}`, 'PUT', next)
		},
		{ tag: 'applyLayout', minGapMs: minGapMs },
	)
}

export async function setAudioChannel(
	instance: TAGMCSInstance,
	outputUuid: string,
	channelUuid: string,
	audioIndex: number = 1,
): Promise<void> {
	if (instance.config.verbose) {
		instance.log(
			'debug',
			`setAudioChannel called with outputUuid=${outputUuid}, channelUuid=${channelUuid}, audioIndex=${audioIndex}`,
		)
	}

	let minGapMs = instance.config.queuedCommandDelay || DEFAULT_MIN_COMMAND_GAP_MS

	if (instance.config.useQueuedCommands == false) {
		minGapMs = 0
	}

	await scheduleCommand(
		instance,
		async () => {
			// Fetch the current output configuration
			let current = await getOutput(instance, outputUuid)

			if (!current) {
				instance.log('error', `Cannot Set Audio Channel: output ${outputUuid} not found`)
				return
			}

			const outputLabel = instance.outputChoices.find((o) => o.id === outputUuid)?.label || ''
			const channelLabel = instance.channelChoices.find((c) => c.id === channelUuid)?.label || ''

			// Deep clone to avoid mutating cache
			const next = JSON.parse(JSON.stringify(current.data))
			next.input = next.input || {}
			next.input.audio = next.input.audio || []

			//find entry where next.input.audio.index == 1, or create it if not found
			let audioEntry = next.input.audio.find((a: any) => a.index === 1)
			if (!audioEntry) {
				audioEntry = { index: 1, channel: '', pid: null }
				next.input.audio.push(audioEntry)
			}

			audioEntry.channel = channelUuid
			audioEntry.audio_index = audioIndex

			instance.log(
				'info',
				`Setting audio channel "${channelLabel}" on output "${outputLabel}" (audio index ${audioIndex})`,
			)

			// Update the output's audio channel in the API
			await fetchJson(instance as TAGMCSInstance, true, `outputs/config/${outputUuid}`, 'PUT', next)
		},
		{ tag: 'setAudioChannel', minGapMs: minGapMs },
	)
}

async function getOutput(instance: TAGMCSInstance, uuid: string): Promise<any> {
	return fetchJson(instance, false, `outputs/config/${uuid}`, 'GET')
}

async function getLayout(instance: TAGMCSInstance, uuid: string): Promise<any> {
	return fetchJson(instance, false, `layouts/config/${uuid}`, 'GET')
}
