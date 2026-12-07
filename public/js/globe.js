'use strict';

// The opening of the map: a turning globe that spins to where the photos are and zooms in,
// then fades into the real map. Drawn on a canvas with d3-geo; the world outline (Natural Earth,
// via world-atlas) ships with the app. Click or press a key to skip it.
//
//   window.photoGlobe.play({ lat, lng }) -> Promise, resolved when the globe is gone

(function () {
	let land = null;

	async function loadLand() {
		if (land) return land;
		const response = await fetch('/vendor/land-110m.json');
		const topo = await response.json();
		land = window.topojson.feature(topo, topo.objects.land);
		return land;
	}

	const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
	const easeIn = (t) => t * t * t;

	async function play({ lat = 30, lng = 10 } = {}) {
		if (!window.d3 || !window.d3.geoOrthographic || !window.topojson) return;
		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		let shape;
		try {
			shape = await loadLand();
		} catch {
			return;
		}

		const canvas = document.createElement('canvas');
		canvas.className = 'globe';
		canvas.setAttribute('aria-hidden', 'true');
		document.body.append(canvas);
		const ctx = canvas.getContext('2d');
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		let w = 0;
		let h = 0;
		const size = () => {
			w = window.innerWidth;
			h = window.innerHeight;
			canvas.width = Math.round(w * dpr);
			canvas.height = Math.round(h * dpr);
		};
		size();
		window.addEventListener('resize', size);

		const projection = window.d3.geoOrthographic().clipAngle(90).precision(0.6);
		const path = window.d3.geoPath(projection, ctx);
		const graticule = window.d3.geoGraticule10();
		const sphere = { type: 'Sphere' };

		// Spin: start well to the east of the target and turn to it; then dive in.
		const spinMs = 2200;
		const diveMs = 1300;
		const startLng = -lng + 210;
		const startLat = -lat * 0.25 - 8;

		return new Promise((resolve) => {
			const t0 = performance.now();
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				window.removeEventListener('resize', size);
				window.removeEventListener('keydown', finish, true);
				canvas.removeEventListener('pointerdown', finish);
				canvas.classList.add('gone');
				setTimeout(() => canvas.remove(), 450);
				resolve();
			};
			window.addEventListener('keydown', finish, true);
			canvas.addEventListener('pointerdown', finish);

			function frame(now) {
				if (done) return;
				const t = now - t0;
				const spin = ease(Math.min(1, t / spinMs));
				const dive = t > spinMs ? easeIn(Math.min(1, (t - spinMs) / diveMs)) : 0;
				const r0 = Math.min(w, h) * 0.36;
				const radius = r0 * (1 + dive * 9);
				projection
					.translate([w / 2, h / 2])
					.scale(radius)
					.rotate([startLng + (-lng - startLng) * spin, startLat + (-lat - startLat) * spin]);

				ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
				ctx.clearRect(0, 0, w, h);
				// Space, fading out as we dive.
				ctx.globalAlpha = 1 - dive;
				const space = ctx.createRadialGradient(w / 2, h / 2, r0 * 0.6, w / 2, h / 2, Math.max(w, h) * 0.8);
				space.addColorStop(0, '#141925');
				space.addColorStop(1, '#06070a');
				ctx.fillStyle = space;
				ctx.fillRect(0, 0, w, h);
				ctx.globalAlpha = 1 - dive * dive;

				// Glow around the globe.
				const glow = ctx.createRadialGradient(w / 2, h / 2, radius * 0.95, w / 2, h / 2, radius * 1.18);
				glow.addColorStop(0, 'rgba(245, 177, 76, 0.28)');
				glow.addColorStop(1, 'rgba(245, 177, 76, 0)');
				ctx.fillStyle = glow;
				ctx.beginPath();
				ctx.arc(w / 2, h / 2, radius * 1.2, 0, Math.PI * 2);
				ctx.fill();

				// Sea, grid, land.
				const sea = ctx.createRadialGradient(w / 2 - radius * 0.35, h / 2 - radius * 0.35, radius * 0.1, w / 2, h / 2, radius);
				sea.addColorStop(0, '#1d2a3d');
				sea.addColorStop(1, '#0c1119');
				ctx.beginPath();
				path(sphere);
				ctx.fillStyle = sea;
				ctx.fill();
				ctx.beginPath();
				path(graticule);
				ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
				ctx.lineWidth = 1;
				ctx.stroke();
				ctx.beginPath();
				path(shape);
				ctx.fillStyle = '#3b4658';
				ctx.fill();
				ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
				ctx.lineWidth = 0.7;
				ctx.stroke();

				// The spot the photos are at.
				const spot = projection([lng, lat]);
				if (spot && spin > 0.6) {
					const pulse = 6 + 4 * Math.sin(t / 160);
					ctx.beginPath();
					ctx.arc(spot[0], spot[1], pulse, 0, Math.PI * 2);
					ctx.fillStyle = 'rgba(245, 177, 76, 0.9)';
					ctx.fill();
				}
				ctx.globalAlpha = 1;

				if (t < spinMs + diveMs) requestAnimationFrame(frame);
				else finish();
			}
			requestAnimationFrame(frame);
		});
	}

	window.photoGlobe = { play };
})();
