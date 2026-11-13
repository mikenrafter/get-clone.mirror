import { describe, it, expect, vi, beforeEach } from 'vitest'
import { CloneRuntimeImpl } from '../src/background/cloneRuntime'
import type { BrowserApi, Cookie, Tab } from '../src/models'
import type { TcLayer } from '../src/background/tcLayer'

function makeBrowserApi(): BrowserApi {
	return {
		menus: {
			create: vi.fn().mockResolvedValue(undefined),
			removeAll: vi.fn().mockResolvedValue(undefined),
			refresh: vi.fn().mockResolvedValue(undefined),
			onShown: { addListener: vi.fn() },
			onClicked: { addListener: vi.fn() },
		},
		tabs: {
			create: vi.fn().mockResolvedValue({ id: 99, index: 1, cookieStoreId: 'firefox-container-2' }),
			get: vi.fn(),
			discard: vi.fn().mockResolvedValue(undefined),
			query: vi.fn().mockResolvedValue([]),
			remove: vi.fn().mockResolvedValue(undefined),
			executeScript: vi.fn().mockResolvedValue([]),
			onUpdated: { addListener: vi.fn() },
		},
		contextualIdentities: {
			query: vi.fn().mockResolvedValue([]),
			get: vi.fn(),
		},
		cookies: {
			getAll: vi.fn().mockResolvedValue([]),
			set: vi.fn().mockResolvedValue(null),
			remove: vi.fn().mockResolvedValue(undefined),
		},
		runtime: {
			sendMessage: vi.fn().mockResolvedValue(false),
			getURL: vi.fn((path: string) => `moz-extension://test/${path}`),
		},
		management: {
			get: vi.fn().mockRejectedValue(new Error('not installed')),
		},
		browsingData: {
			remove: vi.fn().mockResolvedValue(undefined),
		},
	}
}

function makeTcLayer(): TcLayer {
	return {
		extensionId: '{c607c8df-14a7-4f28-894f-29e8722976af}',
		isPresent: vi.fn().mockReturnValue(true),
		initialize: vi.fn().mockResolvedValue(undefined),
		isTempContainer: vi.fn().mockResolvedValue(false),
		createTempContainer: vi.fn().mockResolvedValue({ id: 50, index: 1, cookieStoreId: 'firefox-tmp-1' }),
	}
}

const sourceCookie: Cookie = {
	name: 'session',
	value: 'abc123',
	domain: 'example.com',
	hostOnly: false,
	path: '/',
	secure: true,
	httpOnly: true,
	sameSite: 'lax',
	expirationDate: 1893456000,
	storeId: 'firefox-container-1',
}

const sourceTab: Tab = {
	id: 1,
	url: 'https://example.com/page',
	index: 0,
	cookieStoreId: 'firefox-container-1',
	windowId: 1,
}

function getRegisteredOnUpdatedListener(browserApi: BrowserApi) {
	const addListener = browserApi.tabs.onUpdated.addListener as ReturnType<typeof vi.fn>
	expect(addListener).toHaveBeenCalled()
	return addListener.mock.calls[addListener.mock.calls.length - 1]![0] as (
		id: number,
		changeInfo: { status?: string },
		tab: Tab,
	) => void | Promise<void>
}

describe('CloneRuntimeImpl.cloneToContainer', () => {
	let browserApi: BrowserApi
	let tcLayer: TcLayer

	beforeEach(() => {
		browserApi = makeBrowserApi()
		tcLayer = makeTcLayer()
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue([sourceCookie])
	})

	// firstPartyDomain: null is required when first-party isolation is on (the call throws
	// without it) and reads every first-party domain; partitionKey: {} adds partitioned cookies.
	it('reads every cookie jar of the source cookieStoreId: all first-party domains and partitions', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		expect(browserApi.cookies.getAll).toHaveBeenCalledWith({ storeId: 'firefox-container-1', firstPartyDomain: null, partitionKey: {} })
	})

	it('re-sets each cookie verbatim into the target store', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		expect(browserApi.cookies.set).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'session',
				value: 'abc123',
				domain: 'example.com',
				path: '/',
				secure: true,
				httpOnly: true,
				sameSite: 'lax',
				expirationDate: 1893456000,
				storeId: 'firefox-container-2',
			}),
		)
	})

	it('creates the new tab with cookieStoreId present in the very first tabs.create call', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		expect(browserApi.tabs.create).toHaveBeenCalledTimes(1)
		expect(browserApi.tabs.create).toHaveBeenNthCalledWith(1, {
			cookieStoreId: 'firefox-container-2',
			url: sourceTab.url,
			index: sourceTab.index + 1,
		})
	})

	it('discards the source tab once the new tab finishes loading (status complete, matching id)', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		const listener = getRegisteredOnUpdatedListener(browserApi)
		await listener(99, { status: 'complete' }, { id: 99, index: 1, cookieStoreId: 'firefox-container-2' })

		expect(browserApi.tabs.discard).toHaveBeenCalledWith(sourceTab.id)
		expect(browserApi.tabs.discard).not.toHaveBeenCalledWith(99)
	})

	it('does not discard for updates to an unrelated tab id', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		const listener = getRegisteredOnUpdatedListener(browserApi)
		await listener(12345, { status: 'complete' }, { id: 12345, index: 3 })

		expect(browserApi.tabs.discard).not.toHaveBeenCalled()
	})

	it('does not discard while the new tab is still loading', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		const listener = getRegisteredOnUpdatedListener(browserApi)
		await listener(99, { status: 'loading' }, { id: 99, index: 1, cookieStoreId: 'firefox-container-2' })

		expect(browserApi.tabs.discard).not.toHaveBeenCalled()
	})

	it('omits the domain field for host-only cookies, relying on url instead', async () => {
		const hostOnlyCookie: Cookie = {
			name: 'session',
			value: 'abc123',
			domain: 'localhost',
			hostOnly: true,
			path: '/',
			secure: false,
			httpOnly: true,
			sameSite: 'lax',
			storeId: 'firefox-container-1',
		}
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue([hostOnlyCookie])

		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer({ ...sourceTab, url: 'http://localhost/' }, 'firefox-container-2')

		const setCall = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls[0]![0]
		expect(setCall.domain).toBeUndefined()
		expect(setCall.url).toBe('http://localhost/')
	})

	it('keeps the domain field for domain cookies (non-host-only)', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		const setCall = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls[0]![0]
		expect(setCall.domain).toBe('example.com')
	})

	it('continues copying remaining cookies and still creates the clone tab when one cookie fails to set', async () => {
		const secondCookie: Cookie = { ...sourceCookie, name: 'other', value: 'xyz' }
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue([sourceCookie, secondCookie])
		;(browserApi.cookies.set as ReturnType<typeof vi.fn>)
			.mockRejectedValueOnce(new Error('Invalid domain: ".localhost"'))
			.mockResolvedValueOnce(null)

		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		expect(browserApi.cookies.set).toHaveBeenCalledTimes(2)
		expect(browserApi.tabs.create).toHaveBeenCalledTimes(1)
	})

	// Cloning carries the session of the cloned site only. Copying the whole
	// source container would leak every other site's login into the target.
	it("copies only the cloned site's cookies (its registrable domain and subdomains), not the rest of the container", async () => {
		const cookiesInStore: Cookie[] = [
			sourceCookie, // example.com, domain cookie
			{ ...sourceCookie, name: 'dotted', domain: '.example.com' }, // leading-dot form Firefox reports for domain cookies
			{ ...sourceCookie, name: 'sub', domain: 'accounts.example.com', hostOnly: true }, // subdomain of the site
			{ ...sourceCookie, name: 'other-site', domain: '.other.org' },
			{ ...sourceCookie, name: 'look-alike', domain: 'evil-example.com', hostOnly: true }, // not a subdomain
			{ ...sourceCookie, name: 'suffix-sibling', domain: '.example.com.au' }, // different site with the same prefix
		]
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(cookiesInStore)

		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer({ ...sourceTab, url: 'https://www.example.com/page' }, 'firefox-container-2')

		const copiedNames = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls.map(c => c[0].name)
		expect(copiedNames.slice().sort()).toEqual(['dotted', 'session', 'sub'])
	})

	it('scopes cookies to the registrable domain under a multi-label public suffix (co.uk), not to the suffix', async () => {
		const cookiesInStore: Cookie[] = [
			{ ...sourceCookie, name: 'bbc', domain: '.bbc.co.uk' },
			{ ...sourceCookie, name: 'guardian', domain: '.theguardian.co.uk' },
		]
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(cookiesInStore)

		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer({ ...sourceTab, url: 'https://www.bbc.co.uk/news' }, 'firefox-container-2')

		const copiedNames = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls.map(c => c[0].name)
		expect(copiedNames).toEqual(['bbc'])
	})

	// A partitioned cookie belongs to the top-level site it was set under, whatever
	// its own domain: an embedded widget's login on example.com is part of
	// example.com's session, and example.com's own cookie inside other.org's
	// partition belongs to other.org.
	it('copies cookies in the cloned site\'s partition, keeps the partition, and skips other partitions', async () => {
		const cookiesInStore: Cookie[] = [
			{ ...sourceCookie, name: 'widget', domain: '.widget.org', partitionKey: { topLevelSite: 'https://example.com' } },
			{ ...sourceCookie, name: 'elsewhere', domain: '.example.com', partitionKey: { topLevelSite: 'https://other.org' } },
		]
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(cookiesInStore)

		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer({ ...sourceTab, url: 'https://www.example.com/page' }, 'firefox-container-2')

		const setCalls = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls.map(c => c[0])
		expect(setCalls).toEqual([expect.objectContaining({ name: 'widget', partitionKey: { topLevelSite: 'https://example.com' } })])
	})

	// With first-party isolation on, firstPartyDomain names the site a cookie
	// belongs to, and cookies.set refuses a cookie without it.
	it('under first-party isolation, copies cookies whose first-party domain is the cloned site, keeping it', async () => {
		const cookiesInStore: Cookie[] = [
			{ ...sourceCookie, name: 'own', firstPartyDomain: 'example.com' },
			{ ...sourceCookie, name: 'widget', domain: '.widget.org', firstPartyDomain: 'example.com' },
			{ ...sourceCookie, name: 'elsewhere', firstPartyDomain: 'other.org' },
		]
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue(cookiesInStore)

		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer({ ...sourceTab, url: 'https://www.example.com/page' }, 'firefox-container-2')

		const setCalls = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls.map(c => c[0])
		expect(setCalls).toEqual([
			expect.objectContaining({ name: 'own', firstPartyDomain: 'example.com' }),
			expect.objectContaining({ name: 'widget', firstPartyDomain: 'example.com' }),
		])
	})

	it('leaves partitionKey and firstPartyDomain out of cookies.set for an ordinary cookie', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		const setCall = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls[0]![0]
		expect(setCall).not.toHaveProperty('partitionKey')
		expect(setCall).not.toHaveProperty('firstPartyDomain')
	})

	it('copies no cookies but still opens the clone when the source tab has no host (e.g. about:blank)', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer({ ...sourceTab, url: 'about:blank' }, 'firefox-container-2')

		expect(browserApi.cookies.set).not.toHaveBeenCalled()
		expect(browserApi.tabs.create).toHaveBeenCalledTimes(1)
	})

	it('never calls tabs.remove or tabs.update on the source tab (discard-only)', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToContainer(sourceTab, 'firefox-container-2')

		const listener = getRegisteredOnUpdatedListener(browserApi)
		await listener(99, { status: 'complete' }, { id: 99, index: 1, cookieStoreId: 'firefox-container-2' })

		// tabs.remove now exists on TabsApi (needed by clearRuntime's clear-domain-data flow),
		// so the guardrail here is behavioral: the clone flow itself must never call it.
		expect(browserApi.tabs.remove).not.toHaveBeenCalled()
		expect('update' in browserApi.tabs).toBe(false)
		expect(browserApi.tabs.discard).toHaveBeenCalledTimes(1)
		expect(browserApi.tabs.discard).toHaveBeenCalledWith(sourceTab.id)
	})
})

describe('CloneRuntimeImpl.cloneToTemporary', () => {
	let browserApi: BrowserApi
	let tcLayer: TcLayer
	let callOrder: string[]

	beforeEach(() => {
		browserApi = makeBrowserApi()
		tcLayer = makeTcLayer()
		callOrder = []
		;(tcLayer.createTempContainer as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			callOrder.push('createTempContainer')
			return { id: 50, index: 1, cookieStoreId: 'firefox-tmp-1' }
		})
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			callOrder.push('cookies.getAll')
			return [sourceCookie]
		})
		;(browserApi.cookies.set as ReturnType<typeof vi.fn>).mockImplementation(async () => {
			callOrder.push('cookies.set')
			return null
		})
	})

	it('creates the temp container tab via tcLayer with the source url/index/windowId', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToTemporary(sourceTab)

		expect(tcLayer.createTempContainer).toHaveBeenCalledWith(
			sourceTab.url,
			sourceTab.index + 1,
			sourceTab.windowId,
		)
	})

	it('copies cookies from the source store into the new temp container store, in order after tab creation', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToTemporary(sourceTab)

		expect(browserApi.cookies.getAll).toHaveBeenCalledWith({ storeId: 'firefox-container-1', firstPartyDomain: null, partitionKey: {} })
		expect(browserApi.cookies.set).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'session',
				value: 'abc123',
				domain: 'example.com',
				path: '/',
				secure: true,
				httpOnly: true,
				sameSite: 'lax',
				expirationDate: 1893456000,
				storeId: 'firefox-tmp-1',
			}),
		)
		expect(callOrder).toEqual(['createTempContainer', 'cookies.getAll', 'cookies.set'])
	})

	it("copies only the cloned site's cookies into the temp container", async () => {
		;(browserApi.cookies.getAll as ReturnType<typeof vi.fn>).mockResolvedValue([
			sourceCookie,
			{ ...sourceCookie, name: 'other-site', domain: '.other.org' },
		])

		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToTemporary(sourceTab)

		const copiedNames = (browserApi.cookies.set as ReturnType<typeof vi.fn>).mock.calls.map(c => c[0].name)
		expect(copiedNames).toEqual(['session'])
	})

	it('discards the source tab once the new temp container tab finishes loading', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToTemporary(sourceTab)

		const listener = getRegisteredOnUpdatedListener(browserApi)
		await listener(50, { status: 'complete' }, { id: 50, index: 1, cookieStoreId: 'firefox-tmp-1' })

		expect(browserApi.tabs.discard).toHaveBeenCalledWith(sourceTab.id)
	})

	it('does not discard for updates to an unrelated tab id', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToTemporary(sourceTab)

		const listener = getRegisteredOnUpdatedListener(browserApi)
		await listener(777, { status: 'complete' }, { id: 777, index: 4 })

		expect(browserApi.tabs.discard).not.toHaveBeenCalled()
	})

	it('does not call tabs.create directly — the new tab comes from tcLayer', async () => {
		const runtime = new CloneRuntimeImpl({ browserApi, tcLayer })
		await runtime.cloneToTemporary(sourceTab)

		expect(browserApi.tabs.create).not.toHaveBeenCalled()
	})
})
