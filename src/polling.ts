import { InstanceStatus } from '@companion-module/base'
import type { TAGMCSInstance } from './main.js'
import { fetchJson, BuildOutputChoices, BuildLayoutChoices, BuildChannelChoices, BuildDeviceChoices } from './utils.js'

/** The longest wait between retries while the MCS does not answer. */
const MAX_RETRY_DELAY_MS = 30_000

/**
 * How long to wait before the next poll: the polling rate while the MCS answers. While it does not, the wait
 * starts at the polling rate and doubles on each failed poll, but never exceeds 30 s, so polling retries forever.
 */
export function NextPollDelay(pollingRate: number, failedPolls: number): number {
	if (failedPolls === 0) {
		return pollingRate
	}
	return Math.min(MAX_RETRY_DELAY_MS, pollingRate * 2 ** (failedPolls - 1))
}

export function StartPolling(instance: TAGMCSInstance, interval = 5000): void {
	StopPolling(instance)

	if (instance.config.verbose) {
		instance.log('debug', `Starting polling every ${interval} ms`)
	}

	// A poll still running from an earlier start sees the generation change and schedules nothing more
	const generation = instance.pollGeneration
	const schedule = (delay: number) => {
		instance.pollTimer = setTimeout(() => {
			instance.pollTimer = undefined
			// getState reports a failed poll itself; the next poll is scheduled after this one ends, so polls
			// never overlap even when reading every layout's tiles outlasts the interval
			void getState(instance).finally(() => {
				if (instance.pollGeneration === generation) {
					schedule(NextPollDelay(interval, instance.failedPolls ?? 0))
				}
			})
		}, delay)
	}
	schedule(NextPollDelay(interval, instance.failedPolls ?? 0))
}

/** Report the MCS reachable after connecting or after failed polls, once rather than on every poll. */
export function ReportConnectionOk(instance: TAGMCSInstance): void {
	if (instance.failedPolls === 0) {
		return
	}
	if (instance.failedPolls) {
		instance.log('info', `MCS answers again after ${instance.failedPolls} failed attempt(s); polling recovered`)
	}
	instance.failedPolls = 0
	instance.updateStatus(InstanceStatus.Ok)
}

/** Report the MCS unreachable once when it stops answering; polling keeps retrying, backing off, meanwhile. */
export function ReportConnectionFailed(instance: TAGMCSInstance, message: string, error: unknown): void {
	const failedPolls = (instance.failedPolls ?? 0) + 1
	instance.failedPolls = failedPolls
	const retryIn = NextPollDelay(instance.config.pollingRate || 5000, failedPolls)
	if (failedPolls > 1) {
		if (instance.config.verbose) {
			instance.log('debug', `MCS still not answering (attempt ${failedPolls}), retrying in ${retryIn} ms: ${error}`)
		}
		return
	}
	instance.updateStatus(InstanceStatus.ConnectionFailure, message)
	instance.log('error', `${message}: ${error}. Retrying, backing off to at most every ${MAX_RETRY_DELAY_MS / 1000} s.`)
}

export function StopPolling(instance: TAGMCSInstance): void {
	if (instance.config.verbose) {
		instance.log('debug', 'Stopping polling')
	}

	instance.pollGeneration++
	if (instance.pollTimer) {
		clearTimeout(instance.pollTimer)
		instance.pollTimer = undefined
	}
}

export async function getState(instance: TAGMCSInstance): Promise<void> {
	try {
		const outputs = await fetchJson(instance, false, 'outputs/config/')
		const layouts = await fetchJson(instance, false, 'layouts/config/')

		const channels = await fetchJson(instance, false, 'channels/config/')

		const devices = await fetchJson(instance, false, 'devices/config/')

		instance.outputs = Array.isArray(outputs) ? outputs : outputs?.data || []
		instance.layouts = Array.isArray(layouts) ? layouts : layouts?.data || []
		instance.channels = Array.isArray(channels) ? channels : channels?.data || []
		instance.devices = Array.isArray(devices) ? devices : devices?.data || []

		if (instance.config.enableLayoutVariables) {
			await loadLayoutTiles(instance)
		}

		// turning layout variables on or off, or a layout gaining or losing tiles, changes which tile variables exist
		const tileVariables = JSON.stringify([
			instance.config.enableLayoutVariables,
			instance.layouts.map((l) => [l.uuid, l.tiles?.length ?? null]),
		])
		const tileVariablesChanged = tileVariables !== instance.tileVariables
		instance.tileVariables = tileVariables

		//compare these choices to existing ones, and only rebuild if changed
		const outputChoices = BuildOutputChoices(instance)
		const layoutChoices = BuildLayoutChoices(instance)
		const channelChoices = BuildChannelChoices(instance)
		const deviceChoices = BuildDeviceChoices(instance)

		let changed = false
		if (JSON.stringify(outputChoices) !== JSON.stringify(instance.outputChoices)) {
			instance.outputChoices = outputChoices
			changed = true
		}
		if (JSON.stringify(layoutChoices) !== JSON.stringify(instance.layoutChoices)) {
			instance.layoutChoices = layoutChoices
			changed = true
		}
		if (JSON.stringify(channelChoices) !== JSON.stringify(instance.channelChoices)) {
			instance.channelChoices = channelChoices
			changed = true
		}
		if (JSON.stringify(deviceChoices) !== JSON.stringify(instance.deviceChoices)) {
			instance.deviceChoices = deviceChoices
			changed = true
		}

		if (changed) {
			instance.log('debug', 'Choices changed; updating actions, variables, feedbacks')
			instance.updateActions()
			instance.updateVariableDefinitions()
			instance.updateFeedbacks()
		} else if (tileVariablesChanged) {
			instance.log('debug', 'Tile variables changed; updating variables')
			instance.updateVariableDefinitions()
		}

		instance.setVariableValues({
			output_count: instance.outputs.length,
			layout_count: instance.layouts.length,
			channel_count: instance.channels.length,
			device_count: instance.devices.length,
		})

		instance.updateVariables()
		instance.checkAllFeedbacks()

		ReportConnectionOk(instance)
	} catch (e) {
		// A network error, the MCS restarting, and so on. Keep polling: the next poll tries again, and
		// fetchJson logs in again when the MCS no longer accepts the tokens.
		ReportConnectionFailed(instance, 'Polling Failed', e)
	}
}

/**
 * The layout list may leave out each layout's tiles. Read them from the layout itself when it does,
 * so the tile variables cover every layout, not only the ones on an output.
 */
async function loadLayoutTiles(instance: TAGMCSInstance): Promise<void> {
	for (const layout of instance.layouts) {
		if (Array.isArray(layout.tiles)) {
			continue
		}

		try {
			const detail = await fetchJson(instance, false, `layouts/config/${layout.uuid}`)
			const tiles = detail?.data?.tiles ?? detail?.tiles
			if (Array.isArray(tiles)) {
				layout.tiles = tiles
			}
		} catch (e) {
			// one layout failing should not stop the poll; its tiles stay unknown until the next one
			if (instance.config.verbose) {
				instance.log('debug', `Could not read tiles of layout ${layout.uuid}: ${e}`)
			}
		}
	}
}
