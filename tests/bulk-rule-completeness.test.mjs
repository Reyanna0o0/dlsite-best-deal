import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js",import.meta.url),"utf8");
const fn = (name) => source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`))[0];
function runtime() {
  const cache = {bulkRules:{}};
  const state = {response:"unknown",failed:false,parsed:null,requests:0,periods:[],lookups:[]};
  const sandbox = {Date,URL,console:{warn(){}},location:{origin:"https://www.dlsite.com",pathname:"/girls-touch/cart/"},
    CAMPAIGN_SITE_SECTIONS:new Set(["girls","maniax"]),
    dealInsightById:new Map(),loadDealCache:()=>cache,saveDealCache:()=>{},
    PARTIAL_REASON_ORDER:["coupon","cart","metadata","activity"],latestDealContext:{},
    platformSubtotalWithBulkRules:()=>0,buildDealCouponOptions:()=>[],calculateBestReach:()=>null,
    isSingleBuyOptimal:()=>false,refreshHistoryReachBadges:()=>{},
    requestSessionStopped:()=>state.stopped,mapWithConcurrency:async(items,_limit,callback)=>Promise.all(items.map(callback)),
    fetchSameOriginText:async(url,_label,options)=>{
      state.requests++;
      if(state.failed)throw new Error("request failed");
      if(url.pathname.endsWith("product.json")){
        state.lookups.push([url.href,options.anonymous]);
        return JSON.stringify(state.periods);
      }
      return state.response;
    },
    dealCampaignPath:()=>"/maniax/campaign/bulkbuy/=/key/SET/",
    campaignPageIsClosed:(html)=>html==="ended",bulkRuleFromHtml:()=>state.parsed,
  };
  vm.runInNewContext(`const APP_NAME="test";const BULK_RULE_REFRESH_INTERVAL_MS=86400000;
    const BULK_RULE_RETRY_INTERVAL_MS=600000;const BULK_RULE_FETCH_CONCURRENCY=2;
    ${["normalizeBulkbuyKey","dealNumber","dealDateMillis","campaignTime","dealStoreSection",
      "bulkRuleIsActive","bulkRuleRefreshAfter","cachedBulkRuleDecision","bulkRuleIssue",
      "officialCampaignPeriod","ensureBulkRule","bulkRuleMapForProducts","buildInsight"].map(fn).join("\n")}
    globalThis.read=bulkRuleMapForProducts;globalThis.insight=buildInsight;`,sandbox);
  return {cache,state,sandbox};
}
const product = {id:"RJ100001",bulkbuyKey:"SET"};

test("官方结束页与解析失败的负缓存有不同状态", async()=>{
  const ended = runtime();ended.state.response="ended";
  const endedRules = await ended.sandbox.read([product]);
  assert.equal(endedRules.inactiveKeys.has("SET"),true);
  assert.equal(ended.cache.bulkRules.SET.inactiveReason,"ended");
  const info=await ended.sandbox.insight(product,[],[],["activity"]);
  assert.equal(info.partial,false);
  assert.equal(info.activityIssue,"");
  const unknown = runtime();
  const unknownRules = await unknown.sandbox.read([product]);
  assert.equal(unknownRules.inactiveKeys.has("SET"),false);
  assert.ok(unknownRules.unknownReasons.has("SET"));
  assert.equal(unknown.cache.bulkRules.SET.inactiveReason,"unrecognized");
  const pending=await unknown.sandbox.insight(product,[],[]);
  assert.equal(pending.partial,true);
  assert.equal(pending.activityIssue,"合购规则未读全");
});

test("请求失败保留未知原因，短期负缓存避免反复请求", async()=>{
  const {state,cache,sandbox}=runtime();state.failed=true;
  const first=await sandbox.read([product]);
  assert.equal(first.inactiveKeys.has("SET"),false);
  assert.equal(first.unknownReasons.get("SET"),"活动请求未成功");
  assert.equal(cache.bulkRules.SET.inactiveReason,"request-failed");
  await sandbox.read([product]);
  assert.equal(state.requests,1);
});

test("老版本无原因负缓存不能被当作已结束", async()=>{
  const {cache,sandbox}=runtime();
  cache.bulkRules.SET={unavailable:true,fetchedAt:Date.now(),ttlMs:600000};
  const rules=await sandbox.read([product]);
  assert.equal(rules.inactiveKeys.has("SET"),false);
  assert.ok(rules.unknownReasons.has("SET"));
});

test("明确过期且新鲜的缓存活动按结束处理，旧insight过期规则不继续用", async()=>{
  const {cache,sandbox}=runtime();
  const expired={key:"SET",expiresAt:Date.now()-1000,fetchedAt:Date.now(),discountRate:50,minCount:3};
  cache.bulkRules.SET=expired;sandbox.dealInsightById.set(product.id,{bulkRule:expired});
  const rules=await sandbox.read([product]);
  assert.equal(rules.has("SET"),false);
  assert.equal(rules.inactiveKeys.has("SET"),true);
});

test("同一活动只补查一次同商品的官网时间，普通活动与未合购不额外请求",async()=>{
  const {state,sandbox}=runtime();
  state.parsed={key:"SET",minCount:3,discountRate:30,expiresAt:null};
  state.periods=[{workno:"RJ100001",bulkbuy_key:"SET",is_bulkbuy:true,
    bulkbuy_start:"2020-01-01 13:00:00",bulkbuy_end:"2099-06-30 13:59:00"}];
  const rules=await sandbox.read([product,{...product,id:"RJ100002"}]);
  assert.equal(rules.get("SET").expiresAt,Date.parse("2099-06-30T04:59:00Z"));
  assert.deepEqual(state.lookups,[["https://www.dlsite.com/girls/api/=/product.json?workno=RJ100001",true]]);
  const info=await sandbox.insight(product,[],[],["activity","coupon"]);
  assert.deepEqual([...info.partialReasons],["coupon"]);
  assert.equal(state.requests,2);
  const normal=runtime();
  normal.state.parsed={key:"SET",minCount:3,discountRate:30,expiresAt:Date.now()+86400000};
  await normal.sandbox.read([product]);
  await normal.sandbox.insight({id:"RJ100003",bulkbuyKey:""},[],[]);
  assert.equal(normal.state.requests,1);
  assert.equal(normal.state.lookups.length,0);
});

test("同作其他活动、其他译者商品、未生效和只有日期的时间都不能补进报价", async()=>{
  for(const change of [{bulkbuy_key:"OTHER"},{workno:"RJ100002"},{is_bulkbuy:false},{bulkbuy_end:"2099-06-30"}]){
    const {state,sandbox,cache}=runtime();
    state.parsed={key:"SET",minCount:3,discountRate:30,expiresAt:null};
    state.periods=[{workno:"RJ100001",bulkbuy_key:"SET",is_bulkbuy:true,bulkbuy_end:"2099-06-30 13:59:00",...change}];
    const rules=await sandbox.read([product]);
    assert.equal(rules.has("SET"),false);
    assert.equal(rules.unknownReasons.get("SET"),"合购截止时间未确认");
    assert.equal(cache.bulkRules.SET.ttlMs,600000);
    await sandbox.read([product]);
    assert.equal(state.lookups.length,1);
  }
});

test("提前出现的合购编号在开场前不计价，缓存不会延迟到开场以后",async()=>{
  const {state,sandbox,cache}=runtime();
  const start=Date.now()+300000;
  state.response="ended";
  state.periods=[{workno:product.id,bulkbuy_key:"SET",is_bulkbuy:false,bulkbuy_start:start}];
  const rules=await sandbox.read([product]);
  assert.equal(rules.inactiveKeys.has("SET"),true);
  assert.equal(cache.bulkRules.SET.inactiveReason,"upcoming");
  assert.ok(cache.bulkRules.SET.cacheUntil<=start);
  assert.equal((await sandbox.insight(product,[],[])).partial,false);
});

test("只要官方活动规则未开始，即使已注明截止日期也不提前打折",async()=>{
  const {state,sandbox}=runtime();
  state.parsed={key:"SET",minCount:3,discountRate:30,startsAt:Date.now()+60000,expiresAt:Date.now()+86400000};
  const rules=await sandbox.read([product]);
  assert.equal(rules.has("SET"),false);
  assert.equal(rules.inactiveKeys.has("SET"),true);
  assert.equal(state.lookups.length,0);
});

test("同商品切换活动编号后不复用旧活动，停止请求时不补查",async()=>{
  const {state,sandbox}=runtime();
  sandbox.dealInsightById.set(product.id,{bulkRule:{key:"OLD",expiresAt:Date.now()+86400000}});
  const rules=await sandbox.read([product]);
  assert.equal(rules.has("SET"),false);
  assert.equal(state.requests,2);
  state.stopped=true;
  await sandbox.insight({...product,bulkbuyKey:"OTHER"},[],[]);
  assert.equal(state.requests,2);
});

test("旧版缺截止时间的长缓存及时失效，能按同一活动的新规则重新报价",async()=>{
  const {state,sandbox,cache}=runtime();
  cache.bulkRules.SET={key:"SET",expiresAt:null,fetchedAt:Date.now()-610000,ttlMs:86400000};
  state.parsed={key:"SET",discountRate:20,minCount:2,expiresAt:Date.now()+86400000};
  const info=await sandbox.insight(product,[],[],["activity"]);
  assert.equal(info.partial,false);
  assert.equal(info.bulkRule.minCount,2);
  assert.equal(state.requests,1);
  assert.equal((await sandbox.insight({id:"RJ100002",bulkbuyMarked:true},[],[])).activityIssue,"合购编号未读到");
  assert.equal(state.requests,1);
});
