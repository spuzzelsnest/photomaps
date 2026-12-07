'use strict';

// Is there a newer photomaps? Looks at the latest release on GitHub. The app never installs
// itself: the settings screen shows the release page, where the new .exe can be downloaded.

const { newer } = require('./tools');

const REPO = 'spuzzelsnest/photomaps';

function currentVersion() {
	return process.env.PHOTOMAPS_VERSION || require('../package.json').version;
}

async function appUpdate(signal) {
	const current = currentVersion();
	const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
		signal,
		headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'photomaps' }
	});
	if (response.status === 404) return { current, latest: null };
	if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
	const release = await response.json();
	const latest = String(release.tag_name || '').replace(/^v/i, '');
	const exe = (release.assets || []).find((a) => /portable\.exe$/i.test(a.name));
	return {
		current,
		latest,
		update: !!latest && newer(latest, current),
		// Only links on github.com for this repository are passed on to the page.
		url: String(release.html_url || '').startsWith(`https://github.com/${REPO}/`) ? release.html_url : `https://github.com/${REPO}/releases/latest`,
		download: exe && String(exe.browser_download_url).startsWith(`https://github.com/${REPO}/`) ? exe.browser_download_url : null
	};
}

module.exports = { appUpdate, currentVersion, REPO };
