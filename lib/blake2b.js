'use strict';

// BLAKE2b (RFC 7693) with a chosen digest length, in plain JavaScript.
// Node's own crypto only offers the 64-byte BLAKE2b; the photo map uses the 20-byte one, the same
// as photoSort (Python: hashlib.blake2b(digest_size=20)), so their hashes can be compared.
// 64-bit words are kept as pairs of 32-bit numbers (low, high) in a Uint32Array.

const IV = new Uint32Array([
	0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a,
	0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19
]);

const SIGMA = [
	[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
	[14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
	[11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
	[7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
	[9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
	[2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
	[12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
	[13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
	[6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
	[10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]
];
// Message word offsets (in 32-bit units) per round, worked out once.
const SIGMA2 = SIGMA.concat(SIGMA.slice(0, 2)).map((row) => row.map((i) => i * 2));

class Blake2b {
	constructor(outLength = 20) {
		if (!(outLength >= 1 && outLength <= 64)) throw new RangeError('BLAKE2b length must be 1 to 64 bytes');
		this.outLength = outLength;
		this.h = new Uint32Array(IV);
		this.h[0] ^= 0x01010000 ^ outLength;   // parameter block: digest length, no key, fanout 1, depth 1
		this.buf = new Uint8Array(128);
		this.used = 0;                        // bytes in buf
		this.t0 = 0;                          // bytes hashed so far (low and high 32 bits)
		this.t1 = 0;
		this.v = new Uint32Array(32);
		this.m = new Uint32Array(32);
	}

	update(data) {
		const input = data instanceof Uint8Array ? data : Buffer.from(data);
		let at = 0;
		while (at < input.length) {
			// Only compress a full buffer when more input follows: the last block is compressed in digest().
			if (this.used === 128) {
				this.count(128);
				this.compress(false);
				this.used = 0;
			}
			const take = Math.min(128 - this.used, input.length - at);
			this.buf.set(input.subarray(at, at + take), this.used);
			this.used += take;
			at += take;
		}
		return this;
	}

	digest(encoding = 'hex') {
		this.count(this.used);
		this.buf.fill(0, this.used);
		this.compress(true);
		const out = Buffer.alloc(this.outLength);
		for (let i = 0; i < this.outLength; i++) out[i] = this.h[i >> 2] >>> (8 * (i & 3));
		return encoding ? out.toString(encoding) : out;
	}

	count(bytes) {
		this.t0 += bytes;
		if (this.t0 >= 0x100000000) {
			this.t0 -= 0x100000000;
			this.t1++;
		}
	}

	compress(last) {
		const { v, m, h, buf } = this;
		for (let i = 0; i < 16; i++) {
			v[i] = h[i];
			v[i + 16] = IV[i];
		}
		v[24] ^= this.t0;
		v[25] ^= this.t1;
		if (last) {
			v[28] = ~v[28];
			v[29] = ~v[29];
		}
		for (let i = 0; i < 32; i++) m[i] = buf[i * 4] | (buf[i * 4 + 1] << 8) | (buf[i * 4 + 2] << 16) | (buf[i * 4 + 3] << 24);
		for (let r = 0; r < 12; r++) {
			const s = SIGMA2[r];
			g(v, m, 0, 8, 16, 24, s[0], s[1]);
			g(v, m, 2, 10, 18, 26, s[2], s[3]);
			g(v, m, 4, 12, 20, 28, s[4], s[5]);
			g(v, m, 6, 14, 22, 30, s[6], s[7]);
			g(v, m, 0, 10, 20, 30, s[8], s[9]);
			g(v, m, 2, 12, 22, 24, s[10], s[11]);
			g(v, m, 4, 14, 16, 26, s[12], s[13]);
			g(v, m, 6, 8, 18, 28, s[14], s[15]);
		}
		for (let i = 0; i < 16; i++) h[i] ^= v[i] ^ v[i + 16];
	}
}

// v[a] += v[b] + x (64-bit, as low/high pairs)
function add3(v, a, b, xl, xh) {
	let lo = v[a] + v[b];
	let hi = v[a + 1] + v[b + 1] + (lo >= 0x100000000 ? 1 : 0);
	lo >>>= 0;
	const lo2 = lo + xl;
	hi = hi + xh + (lo2 >= 0x100000000 ? 1 : 0);
	v[a] = lo2;
	v[a + 1] = hi;
}

// v[d] = (v[d] ^ v[a]) rotated right by n bits (n = 16, 24, 32 or 63)
function xorRot(v, d, a, n) {
	const lo = v[d] ^ v[a];
	const hi = v[d + 1] ^ v[a + 1];
	if (n === 32) {
		v[d] = hi;
		v[d + 1] = lo;
	} else if (n < 32) {
		v[d] = (lo >>> n) | (hi << (32 - n));
		v[d + 1] = (hi >>> n) | (lo << (32 - n));
	} else {
		// 63: a rotate right by 63 is a rotate left by 1
		v[d] = (lo << 1) | (hi >>> 31);
		v[d + 1] = (hi << 1) | (lo >>> 31);
	}
}

function g(v, m, a, b, c, d, x, y) {
	add3(v, a, b, m[x], m[x + 1]);
	xorRot(v, d, a, 32);
	add3(v, c, d, 0, 0);
	xorRot(v, b, c, 24);
	add3(v, a, b, m[y], m[y + 1]);
	xorRot(v, d, a, 16);
	add3(v, c, d, 0, 0);
	xorRot(v, b, c, 63);
}

module.exports = { Blake2b };
