/** Await a completed logical data read, including silent revision checks. */
export async function waitForDataRead(page, action) {
  const previous = await page.evaluateHandle(() => window.__trendDataPerformance.at(-1));
  try {
    await action();
    await page.waitForFunction(prior => window.__trendDataPerformance.at(-1) !== prior,
      previous, {timeout: 30000});
    return await page.evaluate(() => window.__trendDataPerformance.at(-1));
  } finally {
    await previous.dispose();
  }
}
