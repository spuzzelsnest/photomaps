'use strict';

// Reads the settings file (.env, or settings.env in the app's data folder: see lib/paths.js) into
// process.env, if there is one.
// Variables already set in the environment win over the file.

const fs = require('node:fs');
const { settings: ENV_FILE } = require('./paths');

function loadEnv() {
	if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

module.exports = { loadEnv, ENV_FILE };
