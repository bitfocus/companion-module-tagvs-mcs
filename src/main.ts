import { InstanceBase, type CompanionVariableValues, type SomeCompanionConfigField } from '@companion-module/base'

import { GetConfigFields, type ModuleConfig } from './config.js'
import { UpgradeScripts } from './upgrades.js'

import { UpdateActions, type ActionsSchema } from './actions.js'
import { UpdateFeedbacks, type FeedbacksSchema } from './feedbacks.js'
import { UpdateVariableDefinitions, UpdateVariables } from './variables.js'

import { InitConnection } from './api.js'
import { StopPolling } from './polling.js'

export type ModuleTypes = {
	config: ModuleConfig
	secrets: undefined
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: CompanionVariableValues // one set per output and layout, so not known ahead
}

export { UpgradeScripts }

export class TAGMCSInstance extends InstanceBase<ModuleTypes> {
	config!: ModuleConfig // Setup in init()

	pollTimer: NodeJS.Timeout | undefined = undefined // The next poll
	pollGeneration: number = 0 // Bumped on each start and stop of polling, so a poll still running from before schedules nothing
	failedPolls: number | undefined = undefined // Connects and polls failed in a row; unknown until the first one
	baseUrl: string = '' // Base URL for the TAG MCS API

	outputs: any[] = [] // Cached outputs from the API
	layouts: any[] = [] // Cached layouts from the API
	channels: any[] = [] // Cached audio channels from the API
	devices: any[] = [] // Cached devices from the API

	outputChoices: Array<{ id: string; label: string }> = []
	layoutChoices: Array<{ id: string; label: string }> = []
	channelChoices: Array<{ id: string; label: string }> = []
	deviceChoices: Array<{ id: string; label: string }> = []

	tileVariables: string = '' // Layout variables setting and tile count per layout at the last poll, to know when tile variables change

	selectedOutput: string = ''
	selectedLayout: string = ''
	selectedTileNumber: number = 1
	selectedVideoChannel: string = ''
	selectedAudioChannel: string = ''

	selectedDevice: string = ''

	_commandChain?: Promise<any>
	_lastCommandAt?: number

	constructor(internal: unknown) {
		super(internal)
	}

	async init(config: ModuleConfig): Promise<void> {
		this.config = config

		this.updateActions() // export actions
		this.updateFeedbacks() // export feedbacks
		this.updateVariableDefinitions() // export variable definitions

		// Not awaited: Companion fails init if it doesn't return promptly, and an unreachable MCS can take longer
		void this.initConnection()
	}

	// When module gets deleted
	async destroy(): Promise<void> {
		StopPolling(this) // Stop any ongoing polling
		this.log('debug', 'destroy')
	}

	async configUpdated(config: ModuleConfig): Promise<void> {
		this.config = config

		void this.initConnection()
	}

	// Return config fields for web config
	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields()
	}

	updateActions(): void {
		UpdateActions(this)
	}

	updateFeedbacks(): void {
		UpdateFeedbacks(this)
	}

	updateVariableDefinitions(): void {
		UpdateVariableDefinitions(this)
	}

	updateVariables(): void {
		UpdateVariables(this)
	}

	async initConnection(): Promise<void> {
		await InitConnection(this)
	}
}

export default TAGMCSInstance
