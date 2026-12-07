'use strict';

// Runs photomaps without Electron, in your browser: npm run serve (PORT=8460 by default).
// Handy while working on the page; data goes to data/ in the project folder.

const { startServer } = require('../lib/server');

startServer({ port: Number(process.env.PORT) || 8460 }).then((s) => {
	const stop = () => { s.close(); process.exit(0); };
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
}, (err) => {
	console.error(err.code === 'EADDRINUSE' ? 'That port is in use: set PORT=...' : err.message);
	process.exit(1);
});
