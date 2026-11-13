import type { BrowserApi, Tab } from '../models'
import { getBaseDomain, hostnameOf, isOnSite } from './siteDomain'

export interface ClearRuntime {
	clearDomain(tab: Tab): Promise<void>
}

export interface ClearRuntimeDeps {
	readonly browserApi: BrowserApi
}

export class ClearRuntimeImpl implements ClearRuntime {
	constructor(private readonly deps: ClearRuntimeDeps) {}

	async clearDomain(tab: Tab): Promise<void> {
		const { browserApi } = this.deps

		// A tab with no host (file:, data:) has no site; matching on '' would close
		// every other host-less tab in the container.
		const hostname = hostnameOf(tab.url)
		if (hostname === '') throw new Error(`get-clone: no site to clear for ${tab.url ?? 'a tab without a URL'}`)
		const baseDomain = getBaseDomain(hostname)

		const tabs = await browserApi.tabs.query({
			...(tab.cookieStoreId !== undefined ? { cookieStoreId: tab.cookieStoreId } : {}),
		})

		const matchedTabs = tabs.filter(t => isOnSite(hostnameOf(t.url), baseDomain))

		const distinctHostnames = Array.from(new Set(matchedTabs.map(t => hostnameOf(t.url))))

		for (const matchedTab of matchedTabs) {
			await browserApi.tabs.remove(matchedTab.id as number)
		}

		const hostnames = distinctHostnames.length > 0 ? distinctHostnames : [baseDomain]

		await browserApi.browsingData.remove(
			{
				...(tab.cookieStoreId !== undefined ? { cookieStoreId: tab.cookieStoreId } : {}),
				hostnames,
			},
			{ cookies: true, localStorage: true, indexedDB: true },
		)
	}
}
