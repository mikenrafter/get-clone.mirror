/**
 * With first-party isolation on (privacy.firstparty.isolate, also set by
 * resistFingerprinting setups), every cookie carries the site it was set
 * under, and the cookies API refuses calls that leave firstPartyDomain out.
 * Cloning must still carry the site's session.
 */

import { afterAll, beforeAll, expect, it } from 'vitest'
import { menuItem, selectedTab, type FirefoxSession } from 'firefox-addon-live'
import { SITE, SITE_URL, SESSION_COOKIE, cookieStoreId, cookieValue, ensureContainer, setCookie, startGetClone, tabs } from './getClone'

let session: FirefoxSession
let personalId: number
let personal: string
let work: string

beforeAll(async () => {
	session = await startGetClone({ width: 800, height: 562, prefs: { 'privacy.firstparty.isolate': true } })
	personalId = await ensureContainer(session, 'Personal', 'blue', 'fingerprint')
	personal = cookieStoreId(personalId)
	work = cookieStoreId(await ensureContainer(session, 'Work', 'orange', 'briefcase'))
}, 90_000)

afterAll(async () => {
	await session?.close()
})

it("clones the site's session into another container", async () => {
	const mail = { firstPartyDomain: SITE }
	await setCookie(session, personal, `http://${SITE}/`, SESSION_COOKIE, 'alice', mail)
	// The same widget cookie, set while on another site, belongs to that site.
	await setCookie(session, personal, 'http://widget.example/', 'embed', 'on-other', { firstPartyDomain: 'other.example' })
	await session.openTab(SITE_URL, personalId)

	await session.realClick(selectedTab, { button: 3 })
	await session.waitForPopup('tabContextMenu')
	for (const label of ['Clone to Container', 'Work']) {
		await session.waitForTarget(menuItem('tabContextMenu', label))
		await session.realClick(menuItem('tabContextMenu', label))
	}

	await expect.poll(() => cookieValue(session, work, `http://${SITE}/`, SESSION_COOKIE, mail)).toBe('alice')
	expect(await cookieValue(session, work, 'http://widget.example/', 'embed', { firstPartyDomain: 'other.example' })).toBeNull()
	await expect.poll(async () => (await tabs(session)).filter((tab) => tab.url === SITE_URL).map((tab) => tab.cookieStoreId)).toEqual([personal, work])
	expect(await session.content(`return document.getElementById('greeting')?.textContent || null`)).toBe('Signed in as alice')
})
