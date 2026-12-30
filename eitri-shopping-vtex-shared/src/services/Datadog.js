import Eitri from 'eitri-bifrost'
import VtexCartService from '@/services/vtex/cart/VtexCartService'
import Logger from '@/services/Logger'
import StorageService from '@/services/StorageService'
const AUTH_COOKIES = ['VtexIdclientAutCookie', 'CheckoutDataAccess', 'Vtex_CHKO_Auth', 'vtex_session']
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g

const sanitizeHeaders = headers => {
	const sanitized = {}
	for (const [key, value] of Object.entries(headers)) {
		if (typeof value !== 'string') {
			sanitized[key] = value
			continue
		}
		let clean = value.replace(JWT_PATTERN, '[JWT_REDACTED]')
		if (key.toLowerCase() === 'cookie') {
			clean = clean
				.split(';')
				.map(cookie => {
					const [name, ...rest] = cookie.split('=')
					const isAuth = AUTH_COOKIES.some(authName => name.trim().startsWith(authName))
					return isAuth && rest.length ? `${name}=[REDACTED]` : cookie
				})
				.join(';')
		}
		sanitized[key] = clean
	}
	return sanitized
}

const sanitizeError = error => {
	try {
		if (!error || typeof error !== 'object') return error
		const sanitized = { ...error }
		if (sanitized.request?.headers) {
			sanitized.request = { ...sanitized.request, headers: sanitizeHeaders(sanitized.request.headers) }
		}
		if (sanitized.response?.headers) {
			sanitized.response = { ...sanitized.response, headers: sanitizeHeaders(sanitized.response.headers) }
		}
		return sanitized
	} catch (e) {
		return error
	}

}

const NETWORK_ERROR_PATTERN =
	/timeOutExceeded|timed? ?out|Unable to resolve host|NSURLErrorDomain|connection abort|Connection reset|connection closed|Host unreachable|Network is unreachable|Failed to connect|CertPathValidatorException|Chain validation failed|Hostname .* not verified|SSLHandshake|SSLException|Network request failed|Network Error/i

const getErrorType = error => {
	const message = typeof error === 'string' ? error : error?.message
	if (typeof message === 'string' && NETWORK_ERROR_PATTERN.test(message)) return 'NetworkError'
	return 'Unknown'
}

let _cachedDeviceAndSession = null

export const getNativeAppStateId = async method => {
	try {
		const modules = await Eitri.modules()
		const id = await modules?.appState?.[method]?.()
		return typeof id === 'string' && id ? id : null
	} catch (e) {
		return null
	}
}

const getDeviceAndSession = async () => {
	if (_cachedDeviceAndSession) return _cachedDeviceAndSession
	const deviceId =
		(await getNativeAppStateId('getInstallationId')) || (await StorageService.getStorageItem('device_id'))
	const sessionId = (await getNativeAppStateId('getSessionId')) || (await StorageService.getStorageItem('session_id'))
	const result = { deviceId, sessionId }
	if (deviceId && sessionId) {
		_cachedDeviceAndSession = result
	}
	return result
}

let _cachedNativeVersions = null

const getNativeVersions = async () => {
	if (_cachedNativeVersions) return _cachedNativeVersions
	try {
		const configs = await Eitri.getConfigs()
		_cachedNativeVersions = {
			eitriVersion: configs?.applicationData?.eitriVersion,
			appVersion: configs?.applicationData?.version
		}
		return _cachedNativeVersions
	} catch (e) {
		return {}
	}
}

export const sendDatadogWarningLog =async (data = {}, method) => {
	try {
		const [{ deviceId, sessionId }, nativeVersions] = await Promise.all([
			getDeviceAndSession(),
			getNativeVersions()
		])

		const payload = {
			origin: 'APP-SHOPPING-WARNING',
			eventName: `${window.__eitriAppConf?.slug}`,
			data: {
                application: window.__eitriAppConf?.application || '',
                slug: window.__eitriAppConf?.slug,
                applicationId: window.__eitriAppConf?.applicationId,
                version: window.__eitriAppConf?.version,
				deviceId,
				sessionId,
				...nativeVersions,
				method: method || '',
				...data
			}
		}

		const environment = await Eitri.environment.getName()
		if (environment === 'dev') {
			Logger.log('===Warning===', payload)
			return
		}

		Eitri.http.post('https://api.eitri.tech/analytics/event', payload, {
			'Content-Type': 'application/json',
			'application-id': window.__eitriAppConf?.applicationId
		})
	} catch (e) {
		console.error('Erro sendDatadogWarningLog', e)
	}
}

export const sendDatadogInfoLog = async (data = {}, method) => {
	try {
		const [{ deviceId, sessionId }, nativeVersions] = await Promise.all([
			getDeviceAndSession(),
			getNativeVersions()
		])

		const payload = {
			origin: 'APP-SHOPPING-INFO',
			eventName: `${window.__eitriAppConf?.slug}`,
			data: {
                application: window.__eitriAppConf?.application || '',
                slug: window.__eitriAppConf?.slug,
                applicationId: window.__eitriAppConf?.applicationId,
                version: window.__eitriAppConf?.version,
				deviceId,
				sessionId,
				...nativeVersions,
				method: method || '',
				...data
			}
		}

		const environment = await Eitri.environment.getName()
		if (environment === 'dev') {
			Logger.log('===Info===', payload)
			return
		}

		Eitri.http.post('https://api.eitri.tech/analytics/event', payload, {
			'Content-Type': 'application/json',
			'application-id': window.__eitriAppConf?.applicationId
		})
	} catch (e) {
		console.error('Erro sendDatadogInfoLog', e)
	}
}

export const sendLogOrderAccepted = async cart => {
	try {
		const [device, { deviceId, sessionId }, nativeVersions] = await Promise.all([
			Eitri.device.getInfos(),
			getDeviceAndSession(),
			getNativeVersions()
		])

		const payload = {
			origin: 'APP-SHOPPING-ORDER-ACCEPTED',
			eventName: window.__eitriAppConf?.slug,
			data: {
				application: window.__eitriAppConf?.application || '',
				slug: window.__eitriAppConf?.slug,
				applicationId: window.__eitriAppConf?.applicationId,
				version: window.__eitriAppConf?.version,
				deviceId,
				sessionId,
				...nativeVersions,
				cartId: cart?.orderFormId,
				value: (cart.value / 100).toFixed(2),
				platform: device?.platform,
				state: cart?.shippingData?.address?.state,
				city: cart?.shippingData?.address?.city,
				items: cart?.items?.map((item, index) => {
					const logisticInfo = cart?.shippingData?.logisticsInfo?.find(info => info?.itemIndex === index)
					return {
						id: item.id,
						productId: item.productId,
						name: item.name,
						price: (item.price / 100).toFixed(2),
						imageUrl: item.imageUrl,
						selectedSla: logisticInfo?.selectedSla,
						selectedDeliveryChannel: logisticInfo?.selectedDeliveryChannel
					}
				}),
				payments: cart?.paymentData?.payments?.map(payment => {
					const paymentSystem = cart?.paymentData?.paymentSystems?.find(
						ps => ps.stringId === payment.paymentSystem
					)
					return {
						paymentSystemName: paymentSystem?.name || 'N/D'
					}
				})
			}
		}

		const environment = await Eitri.environment.getName()
		if (environment === 'dev') {
			Logger.log('===OrderAccepted===', payload)
			return
		}

		Eitri.http.post('https://api.eitri.tech/analytics/event', payload, {
			'Content-Type': 'application/json',
			'application-id': window.__eitriAppConf?.applicationId
		})
	} catch (e) {
		console.error('Erro sendLogOrderAccepted', e)
	}
}

export const sendLogError = async (error, method, data = {}, _cart) => {
	try {
		const [device, { deviceId, sessionId }, nativeVersions] = await Promise.all([
			Eitri.device.getInfos(),
			getDeviceAndSession(),
			getNativeVersions()
		])

		const cart = _cart || VtexCartService._CACHED_CART

		const payload = {
			origin: 'APP-SHOPPING-ERROR',
			eventName: `${window.__eitriAppConf?.slug}`,
			data: {
                application: window.__eitriAppConf?.application || '',
                slug: window.__eitriAppConf?.slug,
                applicationId: window.__eitriAppConf?.applicationId,
                version: window.__eitriAppConf?.version,
				deviceId,
				sessionId,
				...nativeVersions,
                device,
				method: method || '',
				email: cart?.clientProfileData?.email,
				cartId: cart?.orderFormId,
				errorType: getErrorType(error),
				error:
					typeof error === 'string'
						? { message: error }
						: {
								message: error?.message,
								stack: error?.stack,
								name: error?.name,
								...sanitizeError(error)
							},
				...data
			}
		}

		const environment = await Eitri.environment.getName()
		if (environment === 'dev') {
			Logger.warn('===sendLogError===', payload)
			return
		}


		Eitri.http.post('https://api.eitri.tech/analytics/event', payload, {
			'Content-Type': 'application/json',
			'application-id': window.__eitriAppConf?.applicationId
		})
	} catch (e) {
		console.error('Erro sendLogError', e)
	}
}

export const sendOrderNotComplete = async (error, method, data = {}, _cart) => {
	try {
		const [device, { deviceId, sessionId }, nativeVersions] = await Promise.all([
			Eitri.device.getInfos(),
			getDeviceAndSession(),
			getNativeVersions()
		])

		const cart = _cart || VtexCartService._CACHED_CART

		const payload = {
			origin: 'APP-SHOPPING-ORDER-NOT-COMPLETED',
			eventName: `${window.__eitriAppConf?.slug}`,
			data: {
				application: window.__eitriAppConf?.application || '',
				slug: window.__eitriAppConf?.slug,
				applicationId: window.__eitriAppConf?.applicationId,
				version: window.__eitriAppConf?.version,
				deviceId,
				sessionId,
				...nativeVersions,
				device,
				method: method || '',
				email: cart?.clientProfileData?.email,
				cartId: cart?.orderFormId,
				errorType: getErrorType(error),
				error:
					typeof error === 'string'
						? { message: error }
						: {
								message: error?.message,
								stack: error?.stack,
								name: error?.name,
								...sanitizeError(error)
							},
				...data
			}
		}

		const environment = await Eitri.environment.getName()
		if (environment === 'dev') {
			Logger.warn('===sendLogError===', payload)
			return
		}


		Eitri.http.post('https://api.eitri.tech/analytics/event', payload, {
			'Content-Type': 'application/json',
			'application-id': window.__eitriAppConf?.applicationId
		})
	} catch (e) {
		console.error('Erro sendLogError', e)
	}
}
