const serverless = require('serverless-http');
const { createApp } = require('../../src/app');

const app = createApp();

const handler = serverless(app, {
  binary: [
    'application/pdf',
    'application/octet-stream',
    'application/msword',
    'application/vnd.*',
    'image/*'
  ],
  request(req) {
    // Normalize path whether Netlify passes /api/... or /.netlify/functions/api/...
    if (req.url && req.url.startsWith('/.netlify/functions/api')) {
      req.url = '/api' + req.url.slice('/.netlify/functions/api'.length);
    }
  }
});

module.exports.handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;
  return handler(event, context);
};
