// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { BiquoteMarketDataService } from '../src/lib/market-data/biquote';
import { BiquoteProvider } from '../src/lib/market-data/biquote-provider';
import { BiquoteDisplayService } from '../src/lib/market-data/biquote-display-service';
import { MarketDataService } from '../src/lib/market-data/service';
import { createPublicMarketDataRouter } from '../src/routes/public-market-data';
import { createProviderFromConfiguration, readMarketDataConfiguration, resolveBiquoteSymbol } from '../src/lib/market-data/config';

const now = Date.UTC(2026, 11, 21, 12);
const clock = () => now;
const gold = { symbol: 'XAUUSD' };
const quote = { ...gold, bid: 2000, ask: 2002, timestamp: now, marketState: 'open', stale: false };
const env = {
  MARKET_DATA_PROVIDER: 'biquote', BIQUOTE_EXTERNAL_DISPLAY_LICENSED: 'true',
  MARKET_DATA_PUBLIC_DISPLAY_ENABLED: 'true', MARKET_DATA_PUBLIC_DISPLAY_PROVIDER: 'biquote',
  BIQUOTE_PUBLIC_DISPLAY_LICENSED: 'true', MARKET_DATA_FEED_MODE: 'live', BIQUOTE_LIVE_FEED_VERIFIED: 'true',
};
const bar = { openTime: now - 3600000, open: 2, high: 3, low: 1, close: 2, volume: 0, isOpen: false };
function provider(payload: unknown) {
  return new BiquoteProvider({ clock, fetcher: async () => Response.json(payload) });
}

describe('Biquote provider', () => {
  it('keeps explicit provider selection independent of landing display', async () => {
    const fetcher = vi.fn(async () => Response.json({symbol:'XAU/USD',close:2000,timestamp:now,is_market_open:true}));
    const config = readMarketDataConfiguration({...env, MARKET_DATA_PROVIDER:'twelvedata', TWELVE_DATA_API_KEY:'fixture',MARKET_DATA_EXTERNAL_DISPLAY_LICENSED:'true'});
    const adapter = createProviderFromConfiguration(config.configuration, fetcher);
    expect(adapter?.id).toBe('twelvedata');
    expect((await adapter?.fetchQuote({symbol:'XAU/USD'}))?.price).toBe(2000);
    expect(createProviderFromConfiguration(readMarketDataConfiguration({...env, MARKET_DATA_PROVIDER:'none'}).configuration)).toBeNull();
    expect(readMarketDataConfiguration({...env,BIQUOTE_SYMBOL_MAP_JSON:'{"XAUUSD":"../bad"}'}).configuration).toBeNull();
    expect(resolveBiquoteSymbol('EUR/USD').symbol).toBe('EURUSD');
    expect(() => resolveBiquoteSymbol('US100')).toThrow();
    expect(() => resolveBiquoteSymbol('XAUUSD',{},'XAUUSDm')).toThrow();
    expect(resolveBiquoteSymbol('XAUUSD',{XAUUSDM:gold},'XAUUSDm')).toEqual(gold);
  });
  it.each([{}, {bid:-1}, {ask:1999}, {mid:2300}, {symbol:'BTCUSD'}, {timestamp:null}, {timestamp:now+1}, {lastQuoteAt:now+1}, {stale:'false'}])('rejects invalid quote %j', async patch => {
    await expect(provider(Object.keys(patch).length ? {...quote,...patch} : {}).fetchQuote(gold)).rejects.toMatchObject({kind:'invalid_response'});
  });
  it.each([
    { delayed: 'false' },
    { isDelayed: 1 },
    { feedMode: null },
    { feedMode: 'realtime' },
    { dataMode: 'unknown' },
    { feedMode: 'live', dataMode: 'delayed' },
    { delayed: true, feedMode: 'live' },
    { delayed: false, isDelayed: true },
  ])('rejects malformed or conflicting provider feed metadata %j', async patch => {
    await expect(provider({...quote,...patch}).fetchQuote(gold))
      .rejects.toMatchObject({kind:'invalid_response'});
  });
  it.each([{stale:true},{timestamp:now-120001},{quoteAgeSeconds:121},{marketState:'closed'},{marketState:null}])('hides unverified price %j',async patch=>{
    const service = new BiquoteDisplayService({env,clock,fetcher:async()=>Response.json({...quote,...patch})});
    expect(await service.getSnapshot('XAUUSD','visitor')).toMatchObject({quote:null,dataMode:'unavailable',freshness:'stale'});
  });
  it('deduplicates HTTP calls and checks freshness again on cache hits',async()=>{
    let t=now;
    const fetcher=vi.fn(async (url:RequestInfo | URL)=>{
      expect(String(url)).toBe('https://biquote.io/api/XAUUSD');
      return Response.json({...quote,feedMode:'live',timestamp:now-119000});
    });
    const service=new BiquoteDisplayService({env,clock:()=>t,fetcher});
    const read=()=>service.getSnapshot('XAUUSD','visitor');
    const [first]=await Promise.all([read(),read()]);
    expect(first).toMatchObject({dataMode:'live',quote:{price:2001}});
    t+=2000;
    expect((await read()).quote).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([[429,'rate_limited'],[404,'unsupported_symbol'],[503,'unavailable'],[200,'invalid_response']])('handles HTTP %s',async (status,kind)=>{
    const adapter=new BiquoteProvider({fetcher:async()=>new Response('not JSON',{status})});
    await expect(adapter.fetchQuote(gold)).rejects.toMatchObject({kind});
  });
  it('aborts a slow request',async()=>{
    const adapter=new BiquoteProvider({timeoutMs:5,fetcher:async(_,init)=>new Promise<Response>((_,reject)=>init?.signal?.addEventListener('abort',()=>reject(new Error())))});
    await expect(adapter.fetchQuote(gold)).rejects.toMatchObject({kind:'timeout'});
  });
  it.each([{bars:[{...bar,high:1}]},{bars:[bar,bar]},{bars:[{...bar,isOpen:null}]},{bars:[{...bar,volume:-1}]},{interval:'1d'},{symbol:'US30'}])('rejects malformed OHLC %j',async patch=>{
    await expect(provider({...gold,interval:'1h',bars:[bar],...patch}).fetchCandles(gold,'1H')).rejects.toMatchObject({kind:'invalid_response'});
  });
  it('only passes completed candles to analysis and omits zero traded volume',async()=>{
    const data=await provider({...gold,interval:'1h',bars:[bar,{...bar,openTime:now,isOpen:true}]}).fetchCandles(gold,'1H');
    expect(data.candles).toEqual([{timestamp:bar.openTime,open:2,high:3,low:1,close:2}]);
  });
  it('accepts one developing candle beyond the requested OHLC limit',async()=>{
    const bars=Array.from({length:101},(_,index)=>({
      ...bar,
      openTime:now-(index+1)*1_800_000,
      isOpen:index===0,
    }));
    const service=new BiquoteMarketDataService({
      clock,
      fetcher:async()=>Response.json({...gold,interval:'30m',bars}),
    });
    const series=await service.getCandles('XAUUSD','30m',{limit:100});
    expect(series.candles).toHaveLength(101);
    expect(series.completedCandles).toHaveLength(100);
    expect(series.developingCandle).toMatchObject({timestamp:now-1_800_000,isOpen:true});
  });
  it('rejects OHLC responses beyond limit plus one developing candle',async()=>{
    const bars=Array.from({length:102},(_,index)=>({
      ...bar,
      openTime:now-(index+1)*1_800_000,
      isOpen:index===0,
    }));
    const service=new BiquoteMarketDataService({
      clock,
      fetcher:async()=>Response.json({...gold,interval:'30m',bars}),
    });
    await expect(service.getCandles('XAUUSD','30m',{limit:100}))
      .rejects.toMatchObject({kind:'invalid_response'});
  });
  it('rejects the extra OHLC bar when it is not a developing candle',async()=>{
    const bars=Array.from({length:101},(_,index)=>({
      ...bar,
      openTime:now-(index+1)*1_800_000,
      isOpen:false,
    }));
    const service=new BiquoteMarketDataService({
      clock,
      fetcher:async()=>Response.json({...gold,interval:'30m',bars}),
    });
    await expect(service.getCandles('XAUUSD','30m',{limit:100}))
      .rejects.toMatchObject({kind:'invalid_response'});
  });
  it('fetches all four intervals and suppresses delayed signals',async()=>{
    const frames:Record<string,number>={'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000};
    const seen:string[]=[];
    const service=new MarketDataService({env,clock,fetcher:async input=>{
      const url=new URL(String(input));
      if(url.pathname==='/api/XAUUSD')return Response.json({...quote,delayed:true});
      expect(url.pathname).toBe('/api/XAUUSD/ohlc');
      const interval=url.searchParams.get('interval')!;
      seen.push(interval);
      const step=frames[interval];
      return Response.json({...gold,interval,bars:Array.from({length:60},(_,i)=>({...bar,openTime:Math.floor(now/step)*step-(60-i)*step}))});
    }});
    const result=await service.analyze('XAUUSD','member');
    expect(seen.sort()).toEqual(['1d','1h','30m','4h']);
    expect(result).toMatchObject({providerId:'biquote',dataMode:'delayed',analysis:{dataSource:'provider_delayed',signal:{decision:'NO_TRADE'}}});
  });
  it('does not expose a live price or signal when provider feed mode is missing',async()=>{
    const frames:Record<string,number>={'30m':1800000,'1h':3600000,'4h':14400000,'1d':86400000};
    const service=new MarketDataService({env,clock,fetcher:async input=>{
      const url=new URL(String(input));
      if(url.pathname==='/api/XAUUSD')return Response.json(quote);
      const interval=url.searchParams.get('interval')!;
      const step=frames[interval];
      return Response.json({...gold,interval,bars:Array.from({length:60},(_,i)=>({
        ...bar,
        openTime:Math.floor(now/step)*step-(60-i)*step,
      }))});
    }});
    const result=await service.analyze('XAUUSD','member');
    expect(result).toMatchObject({
      providerId:'biquote',
      dataMode:'unavailable',
      freshness:'unavailable',
      quote:null,
      analysis:{
        dataSource:'unavailable',
        currentPrice:null,
        signal:{decision:'NO_TRADE'},
      },
    });
  });
});

describe('snapshot licensing',()=>{
  it.each([
    'BIQUOTE_EXTERNAL_DISPLAY_LICENSED',
    'BIQUOTE_PUBLIC_DISPLAY_LICENSED',
    'MARKET_DATA_PUBLIC_DISPLAY_ENABLED',
    'MARKET_DATA_PUBLIC_DISPLAY_PROVIDER',
  ])('keeps the internal public display service disabled when %s is missing',async key=>{
    const fetcher=vi.fn();
    const service=new BiquoteDisplayService({
      env:{...env,[key]:undefined},
      clock,
      fetcher,
    });
    const result=await service.getSnapshot('XAUUSD','visitor','landing');
    expect(result).toMatchObject({quote:null,dataMode:'unavailable',providerId:'none'});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('does not expose Biquote prices through the anonymous landing endpoint',async()=>{
    const app=express().use('/api',createPublicMarketDataRouter());
    const res=await request(app)
      .get('/api/market-data/landing/XAUUSD')
      .expect(503)
      .expect('Cache-Control','no-store');
    expect(res.body).toMatchObject({
      code:'PROVIDER_UNAVAILABLE',
      error:'Public market prices are disabled; no provider quote is returned.',
    });
    expect(res.body).not.toHaveProperty('quote');
    expect(res.body).not.toHaveProperty('price');
    expect(res.body).not.toHaveProperty('bid');
    expect(res.body).not.toHaveProperty('ask');
    expect(res.body).not.toHaveProperty('candles');
    expect(res.body).not.toHaveProperty('bars');
  });
  it('keeps an unconfigured Biquote mode unknown and does not request a quote',async()=>{
    const fetcher=vi.fn(async()=>Response.json(quote));
    const service=new BiquoteDisplayService({
      env:{...env,BIQUOTE_FEED_MODE:undefined,MARKET_DATA_FEED_MODE:undefined},
      clock,
      fetcher,
    });
    const result=await service.getSnapshot('XAUUSD','visitor');
    expect(result).toMatchObject({
      providerId:'biquote',
      dataMode:'unavailable',
      freshness:'unavailable',
      quote:null,
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('displays a fresh quote as delayed when delayed mode is explicitly configured',async()=>{
    const service=new BiquoteDisplayService({
      env:{...env,BIQUOTE_FEED_MODE:'delayed'},
      clock,
      fetcher:async()=>Response.json(quote),
    });
    expect(await service.getSnapshot('XAUUSD','visitor'))
      .toMatchObject({dataMode:'delayed',freshness:'fresh',quote:{price:2001}});
  });
  it('displays provider-declared delayed data as delayed',async()=>{
    const service=new BiquoteDisplayService({
      env:{...env,BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',BIQUOTE_FEED_MODE:'live',BIQUOTE_LIVE_FEED_VERIFIED:'true'},
      clock,
      fetcher:async()=>Response.json({...quote,feedMode:'delayed'}),
    });
    expect(await service.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({dataMode:'delayed',freshness:'fresh',quote:{price:2001}});
  });
  it('hides a fresh quote when live is configured but provider mode is missing',async()=>{
    const service=new BiquoteDisplayService({
      env:{...env,BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',BIQUOTE_FEED_MODE:'live',BIQUOTE_LIVE_FEED_VERIFIED:'true'},
      clock,
      fetcher:async()=>Response.json(quote),
    });
    expect(await service.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({providerId:'biquote',dataMode:'unavailable',freshness:'unavailable',quote:null});
  });
  it('does not classify configured live mode as live without independent verification',async()=>{
    const fetcher=vi.fn(async()=>Response.json({...quote,feedMode:'live'}));
    const service=new BiquoteDisplayService({
      env:{...env,BIQUOTE_FEED_MODE:'live',BIQUOTE_LIVE_FEED_VERIFIED:undefined},
      clock,
      fetcher,
    });
    expect(await service.getSnapshot('XAUUSD','visitor'))
      .toMatchObject({providerId:'biquote',dataMode:'unavailable',freshness:'unavailable',quote:null});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('uses live classification only when the independent verification flag is set',async()=>{
    const service=new BiquoteDisplayService({
      env:{...env,BIQUOTE_FEED_MODE:'live',BIQUOTE_LIVE_FEED_VERIFIED:'true'},
      clock,
      fetcher:async()=>Response.json({...quote,feedMode:'live'}),
    });
    expect(await service.getSnapshot('XAUUSD','visitor'))
      .toMatchObject({dataMode:'live',freshness:'fresh',quote:{price:2001}});
  });
  it('downgrades a verified live configuration when the provider marks a quote delayed',async()=>{
    const service=new BiquoteDisplayService({
      env:{...env,BIQUOTE_FEED_MODE:'live',BIQUOTE_LIVE_FEED_VERIFIED:'true'},
      clock,
      fetcher:async()=>Response.json({...quote,delayed:true}),
    });
    expect(await service.getSnapshot('XAUUSD','visitor'))
      .toMatchObject({dataMode:'delayed',freshness:'fresh',quote:{price:2001}});
  });
  it('keeps the public symbol allowlist and disables landing quotes',async()=>{
    const app=express().use('/api',createPublicMarketDataRouter());
    await request(app).get('/api/market-data/landing/BTCUSD').expect(400);
    const res=await request(app).get('/api/market-data/landing/XAUUSD')
      .expect(503).expect('Cache-Control','no-store');
    expect(res.body).not.toHaveProperty('quote');
  });
  it('preserves the public landing route rate limit without fetching quotes',async()=>{
    const app=express().use('/api',createPublicMarketDataRouter());
    for(let i=0;i<60;i++) {
      await request(app).get('/api/market-data/landing/XAUUSD').expect(503);
    }
    const limited=await request(app).get('/api/market-data/landing/XAUUSD').expect(429);
    expect(limited.body).toMatchObject({code:'REQUEST_RATE_LIMITED',retryAfterSeconds:60});
    expect(limited.body).not.toHaveProperty('quote');
  });
  it('allows member snapshots independently of public-display configuration',async()=>{
    const memberEnv = {
      BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',
      BIQUOTE_EXTERNAL_DISPLAY_LICENSED:'true',
      BIQUOTE_FEED_MODE:'delayed',
    };
    const service = new BiquoteDisplayService({
      env:memberEnv,
      clock,
      fetcher:async()=>Response.json(quote),
    });
    expect(await service.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({dataMode:'delayed',quote:{price:2001}});
    expect(await service.getSnapshot('XAUUSD','visitor','landing'))
      .toMatchObject({dataMode:'unavailable',quote:null});
  });
  it('keeps member snapshots disabled when the explicit member flag is false',async()=>{
    const fetcher=vi.fn(async()=>Response.json(quote));
    const service=new BiquoteDisplayService({
      env:{
        BIQUOTE_MEMBER_DISPLAY_ENABLED:'false',
        MARKET_DATA_PUBLIC_DISPLAY_PROVIDER:'biquote',
        MARKET_DATA_PUBLIC_DISPLAY_ENABLED:'true',
        BIQUOTE_EXTERNAL_DISPLAY_LICENSED:'true',
        BIQUOTE_FEED_MODE:'delayed',
      },
      clock,
      fetcher,
    });
    expect(await service.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({providerId:'none',dataMode:'unavailable',quote:null});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('requires external-display licensing approval for member snapshots',async()=>{
    const fetcher=vi.fn(async()=>Response.json(quote));
    const service=new BiquoteDisplayService({
      env:{
        BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',
        BIQUOTE_FEED_MODE:'delayed',
      },
      clock,
      fetcher,
    });
    expect(await service.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({providerId:'none',dataMode:'unavailable',quote:null});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('keeps member snapshots disabled when configured Biquote symbol mappings are invalid',async()=>{
    const fetcher=vi.fn(async()=>Response.json(quote));
    const service=new BiquoteDisplayService({
      env:{
        BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',
        BIQUOTE_EXTERNAL_DISPLAY_LICENSED:'true',
        BIQUOTE_FEED_MODE:'delayed',
        BIQUOTE_SYMBOL_MAP_JSON:'{"XAUUSD":"../invalid"}',
      },
      clock,
      fetcher,
    });
    expect(await service.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({providerId:'none',dataMode:'unavailable',quote:null});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('keeps public landing prices disabled even when member display is enabled',async()=>{
    const memberService=new BiquoteDisplayService({
      env:{
        BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',
        BIQUOTE_EXTERNAL_DISPLAY_LICENSED:'true',
        BIQUOTE_FEED_MODE:'delayed',
      },
      clock,
      fetcher:async()=>Response.json({...quote,feedMode:'delayed'}),
    });
    expect(await memberService.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({dataMode:'delayed',quote:{price:2001}});

    const app=express().use('/api',createPublicMarketDataRouter());
    const landing=await request(app)
      .get('/api/market-data/landing/XAUUSD')
      .expect(503);
    expect(landing.body).not.toHaveProperty('quote');
    expect(landing.body).not.toHaveProperty('price');
    expect(landing.body).not.toHaveProperty('bid');
    expect(landing.body).not.toHaveProperty('ask');
    expect(landing.body).not.toHaveProperty('candles');
  });
  it('requires operator verification and provider live metadata for live member prices',async()=>{
    const unverified=new BiquoteDisplayService({
      env:{
        BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',
        BIQUOTE_EXTERNAL_DISPLAY_LICENSED:'true',
        BIQUOTE_FEED_MODE:'live',
      },
      clock,
      fetcher:async()=>Response.json({...quote,feedMode:'live'}),
    });
    expect(await unverified.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({dataMode:'unavailable',quote:null});

    const missingProviderMode=new BiquoteDisplayService({
      env:{
        BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',
        BIQUOTE_EXTERNAL_DISPLAY_LICENSED:'true',
        BIQUOTE_FEED_MODE:'live',
        BIQUOTE_LIVE_FEED_VERIFIED:'true',
      },
      clock,
      fetcher:async()=>Response.json(quote),
    });
    expect(await missingProviderMode.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({dataMode:'unavailable',quote:null});

    const verified=new BiquoteDisplayService({
      env:{
        BIQUOTE_MEMBER_DISPLAY_ENABLED:'true',
        BIQUOTE_EXTERNAL_DISPLAY_LICENSED:'true',
        BIQUOTE_FEED_MODE:'live',
        BIQUOTE_LIVE_FEED_VERIFIED:'true',
      },
      clock,
      fetcher:async()=>Response.json({...quote,feedMode:'live'}),
    });
    expect(await verified.getSnapshot('XAUUSD','member:1','member'))
      .toMatchObject({dataMode:'live',freshness:'fresh',quote:{price:2001}});
  });
});
