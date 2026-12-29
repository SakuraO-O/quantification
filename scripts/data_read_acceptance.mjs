/** Await a completed logical data read, including silent revision checks. */
export async function waitForDataRead(page, action) {
  const previous = await page.evaluateHandle(() => window.__trendDataPerformance.at(-1));
  const requests=[];
  const record=response=>{const url=new URL(response.url());if(url.pathname.includes('/quarterly-review/data/'))requests.push({path:url.pathname,query:url.search,status:response.status(),request_id:response.headers()['x-request-id']});};
  page.on('response',record);
  try {
    await action();
    await page.waitForFunction(prior => window.__trendDataPerformance.at(-1) !== prior,
      previous, {timeout: 30000});
    return await page.evaluate(() => window.__trendDataPerformance.at(-1));
  } catch(error) {
    const state=await page.evaluate(()=>({hash:location.hash,hidden:document.querySelector('#financial-prototype')?.hidden,message:document.querySelector('#dd-message')?.textContent,query:window.TrendDataNavigation?.getQueryState(),last:window.__trendDataPerformance?.at(-1)}));
    throw new Error('Data read did not complete '+JSON.stringify({state,requests})+' '+error.message);
  } finally {
    page.off('response',record);
    await previous.dispose();
  }
}
