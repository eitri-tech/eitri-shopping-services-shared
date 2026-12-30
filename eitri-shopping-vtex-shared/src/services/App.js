import Eitri from 'eitri-bifrost'
import Vtex from './Vtex'
import EventBus from '@/services/EventBus'
import RemoteConfig from './RemoteConfig'
import StorageService from './StorageService'
import { sendLogError } from '@/services/Datadog'

let loaded = false

const generateUUID = () => {
	if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
	const bytes = crypto.getRandomValues(new Uint8Array(16))
	bytes[6] = (bytes[6] & 0x0f) | 0x40
	bytes[8] = (bytes[8] & 0x3f) | 0x80
	const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const getNativeAppStateId = async method => {
	try {
		const modules = await Eitri.modules()
		const id = await modules?.appState?.[method]?.()
		return typeof id === 'string' && id ? id : null
	} catch (e) {
		return null
	}
}

export default class App {
	static configs = {
		verbose: false,
		gaVerbose: false
	}

	static tryAutoConfigure = async overwrites => {
		if (loaded) return App.configs

		try {
			console.log('Inicializando eventBus', Vtex.customer.CHANNEL_UTM_PARAMS_KEY)
			EventBus.subscribe({
				channel: Vtex.customer.CHANNEL_UTM_PARAMS_KEY,
				broadcast: true,
				callback: segments => {
					console.log('Executando eventBus', Vtex.customer.CHANNEL_UTM_PARAMS_KEY)
					Vtex.updateSegmentSession(segments)
				}
			})
		} catch (e) {
			console.error('Erro ao configurar eventBus', e)
		}

		const remoteConfig = await RemoteConfig.init(overwrites)

		await App.persistDeviceAndSession()

		try {
			console.log('[SHARED] ********* Config Vtex encontrada, configurando automaticamente *******')
			console.log('[SHARED] Account ======>', remoteConfig.providerInfo.account)
			console.log('[SHARED] Host ======>', remoteConfig.providerInfo.host)
			await Vtex.configure(remoteConfig)
		} catch (error) {
			console.error('[SHARED] Error autoConfigure ', error)
			sendLogError(error, 'tryAutoConfigure')
			throw error
		}

		App.setStatusBarColor(RemoteConfig.getContent('appConfigs.statusBarTextColor'))
		App.startClarity(RemoteConfig.getContent('appConfigs.clarityId'))
		App.setAppName(RemoteConfig.getContent('appConfigs.appName'))
		App.clearSale(RemoteConfig.getContent('appConfigs.checkout.clearSaleAppKey'))
		App.koinFingerprint(RemoteConfig.getContent('appConfigs.checkout.koinOrgId'))

		try {
			App.configs = {
				...App.configs,
				...remoteConfig
			}

			if (!App.configs?.storePreferences?.currencyCode) {
				App.configs = {
					...App.configs,
					storePreferences: {
						...App.configs.storePreferences,
						currencyCode: 'BRL'
					}
				}
			}

			console.log('[SHARED] *********** App configurado com sucesso ************')

			loaded = true
			return App.configs
		} catch (error) {
			console.error('[SHARED] Error App configure ', error)
			sendLogError(error, 'tryAutoConfigure.appConfig')
			throw error
		}
	}

	static setStatusBarColor(color) {
		if (color) {
			const _color = color === 'white' ? 'setStatusBarTextWhite' : 'setStatusBarTextBlack'
			window.EITRI.connector.invokeMethod(_color)
		}
	}

	static startClarity(clarityId) {
		if (clarityId) {
			Eitri.tracking.clarity.init(clarityId).catch(error => {
				console.error('[SHARED] Error ao inicializar Clarity', error)
			})
		}
	}

	static setAppName(appName) {
		try {
			if (!appName) return
			window.__eitriAppConf.application = appName
		} catch (error) {
			console.error('[SHARED] Error ao setar nome do App', error)
		}
	}

	static deviceFingerprint = null

	static persistDeviceAndSession = async () => {
		try {
			const startParams = await Eitri.getInitializationInfos().catch(() => null)
			if (String(startParams?.tabIndex) !== '0') return

			const deviceId =
				(await getNativeAppStateId('getInstallationId')) ||
				(await StorageService.getStorageItem('device_id')) ||
				generateUUID()
			await StorageService.setStorageItem('device_id', deviceId)

			const sessionId = (await getNativeAppStateId('getSessionId')) || generateUUID()
			await StorageService.setStorageItem('session_id', sessionId)

			console.log('[SHARED] Device/Session persisted', { deviceId, sessionId })
		} catch (error) {
			console.error('[SHARED] Error persisting device/session info', error)
			sendLogError(error, 'persistDeviceAndSession')
		}
	}

	static async clearSale(appKey) {
		try {
			if (!appKey) return

			const slug = window.__eitriAppConf?.slug || ''
			if (!slug.includes('checkout')) {
				return
			}

			const disableNativeSdk = RemoteConfig.getContent('clearSaleDisableNativeSdk') === true
			const nativeSessionId = disableNativeSdk ? null : await App.clearSaleNative()
			if (nativeSessionId) {
				App.deviceFingerprint = nativeSessionId
				console.log('[SHARED] ClearSale inicializado via SDK nativo com sessionId', nativeSessionId)
				return
			}

			const sessionId = String(1e7 + Math.floor(99999999 * Math.random()))
			App.deviceFingerprint = sessionId

			window.CsdpObject = 'csdp'
			window.csdp = window.csdp || function () {
				;(window.csdp.q = window.csdp.q || []).push(arguments)
			}
			window.csdp.l = Date.now()

			const script = document.createElement('script')
			script.async = true
			script.src = 'https://device.clearsale.com.br/p/fp.js'
			document.head.appendChild(script)

			window.csdp('app', appKey)
			window.csdp('sessionid', sessionId)

			console.log('[SHARED] ClearSale inicializado com sessionId', sessionId)
		} catch (error) {
			console.error('[SHARED] Error ao inicializar ClearSale', error)
			sendLogError(error, 'clearSale', { appKey: appKey ?? null })
		}
	}

	static async clearSaleNative() {
		let sessionId = null
		try {
			const modules = await Eitri.modules()
			const generateSessionId = modules?.clearSale?.generateSessionId
			const collectDeviceInformation = modules?.clearSale?.collectDeviceInformation
			if (typeof generateSessionId !== 'function' || typeof collectDeviceInformation !== 'function') {
				return null
			}

			const generated = await generateSessionId()
			sessionId = generated?.sessionId
			if (!sessionId) return null

			const collected = await collectDeviceInformation({ sessionId })
			return collected?.sessionId || sessionId
		} catch (error) {
			if (sessionId && String(error).includes('eitri.clearSale.sessionIdAlreadyUsed')) {
				return sessionId
			}
			console.warn('[SHARED] ClearSale SDK nativo indisponível, usando fallback web', error)
			return null
		}
	}

	static koinFingerprint(koinOrgId) {
		try {
			if (!koinOrgId) return

			const slug = window.__eitriAppConf?.slug || ''
			if (!slug.includes('checkout')) {
				return
			}

			console.log('[SHARED] Koin orgId', koinOrgId)

			if (document.getElementById('deviceId_fp')) return

			const script = document.createElement('script')
			script.type = 'text/javascript'
			script.id = 'deviceId_fp'
			script.async = true
			script.src =
				RemoteConfig.getContent('appConfigs.checkout.koinFingerprintScriptUrl') ||
				'https://antifraud.koinlatam.com/risk/fingerprint/statics/track-min.js'
			script.setAttribute('org_id', koinOrgId)

			script.onerror = () => {
				console.error('[SHARED] Error ao carregar script do Koin fingerprint')
				sendLogError(new Error('Koin fingerprint script failed to load'), 'koinFingerprint', {
					appKey: koinOrgId,
					src: script.src
				})
			}

			script.onload = () => {
				try {
					if (typeof window.getSessionID !== 'function') {
						throw new Error('Koin getSessionID is not available')
					}

					const confirmationTimeout = setTimeout(() => {
						console.error('[SHARED] Koin fingerprint não confirmado')
						sendLogError(new Error('Koin fingerprint not confirmed'), 'koinFingerprint', {
							appKey: koinOrgId
						})
					}, 15000)

					window.getSessionID(sessionId => {
						clearTimeout(confirmationTimeout)
						if (!sessionId || typeof sessionId !== 'string') return
						App.deviceFingerprint = sessionId
						console.log('[SHARED] Koin fingerprint inicializado', sessionId)
					})
				} catch (error) {
					console.error('[SHARED] Error ao obter sessionId do Koin', error)
					sendLogError(error, 'koinFingerprint', { appKey: koinOrgId })
				}
			}

			document.body.appendChild(script)
		} catch (error) {
			console.error('[SHARED] Error ao inicializar Koin fingerprint', error)
			sendLogError(error, 'koinFingerprint', { appKey: koinOrgId ?? null })
		}
	}
}
