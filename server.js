'use strict';

const { loadConfig } = require('./backend/config');
const { createStore } = require('./backend/store');
const { createTwitchService } = require('./backend/twitchService');
const { createApp } = require('./backend/app');

const config = loadConfig();
const store = createStore({ file: config.dataFile });
const twitch = createTwitchService({ secretKeys: config.secretKeys, apiClientId: config.apiClientId, apiClientSecret: config.apiClientSecret });
const app = createApp({ config, store, twitch });
const pruner = setInterval(() => store.prune(), 6 * 3600 * 1000);
pruner.unref();

app.server.listen(config.port, () => {
  // eslint-disable-next-line no-console
  console.log('DARE ME is running on port ' + config.port + (config.devHarness ? ' (TEST MODE with fake Twitch)' : '') + (config.adminKey ? ' (admin page on)' : ' (admin page off: set ADMIN_KEY)'));
});

function shutdown() {
  store.close();
  app.close();
  app.server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
