// Playwright route callbacks only receive the first request of a redirect chain.
// Intercept each hop in Chromium so a real 303 can complete with networking off.
export async function offlineConsole(page, origin, errors, respond) {
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Fetch.requestPaused', async ({ requestId, request, resourceType }) => {
    try {
      const url = new URL(request.url);
      if (url.origin !== origin) throw new Error('unexpected console origin');
      const response = await respond(request, url, resourceType);
      if (!response) return await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      const { status, headers, body } = response;
      await cdp.send('Fetch.fulfillRequest', {
        requestId, responseCode: status,
        responseHeaders: Object.entries(headers).flatMap(([name, values]) =>
          [values].flat().map(value => ({ name, value: String(value) }))),
        body: Buffer.from(body ?? '').toString('base64'),
      });
    } catch (error) {
      if (!page.isClosed()) errors.push(error.message);
      await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
    }
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
}
