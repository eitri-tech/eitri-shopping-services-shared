export default function toError(e) {
	if (e && typeof e === 'object') {
		return e
	}

	return new Error(String(e))
}
