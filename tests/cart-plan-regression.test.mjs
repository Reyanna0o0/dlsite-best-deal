import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../userscript/dl-price-tracker.user.js", import.meta.url), "utf8");
const block = (name) => source.match(new RegExp(`// <${name}>([\\s\\S]*?)// </${name}>`))[1];
const fn = (name) => source.match(new RegExp(`  (?:async )?function ${name}\\([\\s\\S]*?(?=\\n  (?:async )?function )`))[0];
const sandbox = { Date, rules: new Map(), dealInsightById: new Map(), location: {pathname:"/maniax/"},
  bulkRuleMapForProducts: async () => sandbox.rules,
  getPriceRecord: async () => null,
  compactCouponListLabel: (coupon) => coupon.name || coupon.id,
  compactOff: (rate) => `${rate}OFF`,
};
vm.runInNewContext(`
const DEAL_PLANNER_MAX_ITEMS = 12;
const DEAL_PLANNER_MAX_COUPONS = 8;
${fn("parseNumberish")}
${block("deal-optimizer-core")}
${block("deal-insight-core")}
${fn("normalizedMetadataProduct")}
${fn("bulkRuleKind")}
${fn("bulkRuleBundle")}
${fn("bulkRuleLabel")}
${fn("plannerItemsFromProducts")}
${fn("plannerCouponsFromDeals")}
${fn("pruneDominatedPlannerCoupons")}
${fn("calculateCartPlans")}
${fn("selectedCartCouponPreview")}
${fn("couponIsCurrent")}
${fn("platformSubtotalWithBulkRules")}
${fn("compareRecommendationOrder")}
${fn("recommendationCombinationFinalTotal")}
${fn("recommendationCombinationRate")}
${fn("spendThresholdCombinations")}
${fn("highestRecommendationCoupons")}
${fn("recommendationCouponEligibility")}
${fn("targetRecommendationOffers")}
${fn("recommendationCandidateMatchesOffer")}
${fn("recommendationRuleForProduct")}
${fn("recommendationCandidatePricing")}
${fn("sortRecommendationCandidates")}
${fn("safeNumber")}
${fn("hasEffectiveDiscount")}
${fn("isSameLanguageHistoryRecord")}
${fn("isRecordNewLowest")}
${fn("calculationUsesCoupon")}
${fn("productsWithRecommendationQuote")}
${fn("recommendationFinalPriceMap")}
${fn("buildBundleRecommendations")}
globalThis.api = {calculateBestReach, calculateHypotheticalPrice, isSingleBuyOptimal,
  calculateCartPlans, optimizeDealPlan, groupDealCoupons, buildDealCouponOptions, recommendationFinalPriceMap,
  selectedCartCouponPreview, recommendationCandidatePricing,
  buildBundleRecommendations, normalizeDealCoupon, couponMatchesDealProduct, normalizedMetadataProduct};
`, sandbox);
const api = sandbox.api;
const coupon = (overrides = {}) => ({id:"C", name:"测试券", conditionType:"all",
  discountType:"percent", discount:20, minCount:1, minSpend:0, maxDiscount:0,
  instances:1, ...overrides});
const product = (id, price = 1000, overrides = {}) => ({id, price, officialPrice:price, ...overrides});

// 官网购物车的两份报价，商品编号已替换。首尾价格相同，只有第一件在券的适用范围内。
const sampleCart = [396,198,1386,1584,770,396].map((price, i) =>
  product(`RJ10000${i+1}`, price, {officialPrice:i === 4 ? 1540 : 1980}));
const translated = {
  coupon_id:"translations", coupon_name:"可用于翻译作品的30%OFF优惠券！【满3部可用】",
  discount_type:"rate", discount:30, condition_type:"id_all",
  conditions:{product_all:sampleCart.slice(0,5).map(p=>p.id),post_condition:{count:3,price:1}},
};

test("五件按平台现价逐件舍去券优惠的小数，4334 减 1298 应付 3036", async () => {
  sandbox.rules = new Map();
  const five = sampleCart.slice(0,5);
  const result = await api.calculateCartPlans(five,api.groupDealCoupons([translated]));
  assert.equal(result.singleQuote.subtotal,4334);
  assert.equal(result.singleQuote.total,3036);
  assert.equal(result.currentBestTotal,3036);
  assert.equal(result.singleQuote.discount,1298);
  assert.deepEqual(Array.from(api.recommendationFinalPriceMap(result).values()),[278,139,971,1109,539]);
});

test("第六件同价但不享翻译券，六件 4730 合单应付 3432，拆单不再虚报节省", async () => {
  sandbox.rules = new Map();
  const coupons = api.groupDealCoupons([translated]);
  const result = await api.calculateCartPlans(sampleCart,coupons);
  assert.equal(result.singleQuote.total,3432);
  assert.equal(result.singleQuote.discount,1298);
  assert.equal(result.currentBestTotal,3432);
  assert.equal(result.currentPlan.orders.length,1);
  assert.equal(result.orderPlans.length,1);
  assert.equal(result.splitPlan,null);
  assert.deepEqual(Array.from(result.singleQuote.targetIds),translated.conditions.product_all);
  const prices = api.recommendationFinalPriceMap(result);
  assert.equal(prices.get("RJ100001"),278);
  assert.equal(prices.get("RJ100006"),396);
  const [option] = api.buildDealCouponOptions(coupons,sampleCart[0],sampleCart);
  assert.equal(option.ready,true);
  assert.equal(option.eligibleCartCount,5);
  assert.equal(option.incompatibleCount,1);
  assert.equal(api.buildDealCouponOptions(coupons,sampleCart[5],sampleCart).length,0);
});

test("混购时仅适用作品能凑件数，另外一张券确实更省时才分单", async () => {
  sandbox.rules = new Map();
  const three = [sampleCart[0],sampleCart[1],sampleCart[5]];
  const coupons = api.groupDealCoupons([translated]);
  const [option] = api.buildDealCouponOptions(coupons,three[0],three);
  assert.equal(option.countShortfall,1);
  assert.equal(option.ready,false);
  assert.equal((await api.calculateCartPlans(three,coupons)).currentBestTotal,990);
  const labelOnly=api.groupDealCoupons([{...translated,conditions:{product_all:translated.conditions.product_all}}]);
  assert.equal(labelOnly[0].minCount,3);
  assert.equal((await api.calculateCartPlans(three,labelOnly)).currentBestTotal,990);
  const other = {coupon_id:"extra",coupon_name:"另一张券",discount_type:"rate",discount:15,
    condition_type:"id_all",conditions:{product_all:[sampleCart[5].id]}};
  const result = await api.calculateCartPlans(sampleCart,api.groupDealCoupons([translated,other]));
  assert.equal(result.singleQuote.total,3432);
  assert.equal(result.currentBestTotal,3373);
  assert.deepEqual(Array.from(result.currentPlan.orders,o=>o.total).sort((a,b)=>a-b),[337,3036]);
  assert.equal(result.orderPlans.length,2);
});

test("券名相似或范围相同不能共用混购资格，明确的全单限制优先", async () => {
  sandbox.rules = new Map();
  const strict = {...translated,coupon_id:"strict",coupon_name:"指定作品30%OFF优惠券！【满3部可用】"};
  const restricted = {...translated,condition_info:"订单内全部作品必须符合使用条件"};
  for (const raw of [strict,restricted,{...translated,discount:20}]) {
    const [group] = api.groupDealCoupons([raw]);
    const result = await api.calculateCartPlans(sampleCart,[group]);
    assert.equal(result.singleQuote.total,4730);
    assert.equal(api.buildDealCouponOptions([group],sampleCart[0],sampleCart)[0].ready,false);
  }
  assert.equal(api.groupDealCoupons([translated,strict]).length,2);
  assert.ok(api.groupDealCoupons([translated,restricted])[0].ruleIssues.length);
});

test("其他券仅在整车官方试算与逐件报价完全一致时允许本次合单，不影响子集", async () => {
  sandbox.rules = new Map();
  const raw = {...translated,coupon_name:"本月指定作品30%OFF！【满3部可用】"};
  const groups=api.groupDealCoupons([raw]);
  const text=`小计（6作）\n4,730 JPY 11,440 JPY\n有可以使用的优惠券\n${raw.coupon_name}\n使用优惠券时\n3,432 JPY`;
  const read=(innerText,active=sampleCart,products=sampleCart,coupons=groups)=>
    api.selectedCartCouponPreview({body:{innerText}},active,products,coupons);
  const preview=read(text,sampleCart.slice().reverse());
  assert.equal(preview.total,3432);
  assert.equal(preview.subtotal,4730);
  const result=await api.calculateCartPlans(sampleCart,groups,preview);
  assert.equal(result.singleQuote.confirmedByCart,true);
  assert.equal(result.singleQuote.total,3432);
  assert.equal(result.currentPlan.orders.length,1);
  assert.equal(result.currentPlan.savings,1298);
  assert.equal((await api.calculateCartPlans(sampleCart,groups)).singleQuote.total,4730);
  assert.equal((await api.calculateCartPlans(sampleCart.slice(1),groups)).singleQuote.total,4334);
  for (const changed of [text+text,text.replace("6作","5作"),text.replace("4,730","4,731"),
    text.replaceAll("JPY","CNY"),text.replace("本月","下月")]) assert.equal(read(changed),null);
  assert.equal(read(text,sampleCart,sampleCart.slice(0,5)),null);
  assert.equal(read(text,sampleCart,[...sampleCart.slice(0,5),product("RJ999999",396)]),null);
  assert.equal(read(text,sampleCart,[{...sampleCart[0],price:395},...sampleCart.slice(1)]),null);
  assert.equal(read(text,sampleCart,sampleCart,[...groups,...groups]),null);
  assert.equal(read(text,sampleCart,sampleCart,api.groupDealCoupons([{...raw,info:"不可混购"}])),null);
  const mismatch=await api.calculateCartPlans(sampleCart,groups,read(text.replace("3,432","3,430")));
  assert.equal(mismatch.singleQuote.total,4730);
  assert.equal(mismatch.previewConflict.total,3430);
  assert.equal(mismatch.splitPlan,null);
  assert.equal(mismatch.orderPlans.length,1);
  assert.ok(mismatch.limitations.some(note=>note.includes("试算与逐件计算不一致")));
  const sameName=api.groupDealCoupons([translated]);
  const higher=read(text.replace(raw.coupon_name,translated.coupon_name).replace("3,432","3,435"),
    sampleCart,sampleCart,sameName);
  assert.equal((await api.calculateCartPlans(sampleCart,sameName,higher)).previewConflict.total,3435);
});

test("翻译券的官方分类限制、金额门槛与逐件价格对凑单候选同样生效", async () => {
  sandbox.rules = new Map();
  const products=sampleCart.map((item,i)=>({...item,customGenres:i<5?["included"]:[]}));
  const raw={...translated,condition_type:"custom_genre",conditions:{
    custom_genre:["included"],post_condition:{count:3,price:1},price_sum:4400}};
  const groups=api.groupDealCoupons([raw]);
  const [option]=api.buildDealCouponOptions(groups,products[0],products);
  assert.equal(option.spendShortfall,66);
  assert.equal(option.ready,false);
  assert.equal((await api.calculateCartPlans(products,groups)).currentBestTotal,4730);
  const eligible=api.groupDealCoupons([{...raw,conditions:{...raw.conditions,price_sum:4334}}]);
  assert.equal((await api.calculateCartPlans(products,eligible)).singleQuote.total,3432);
  assert.equal(api.recommendationCandidatePricing(products[0],{coupon:eligible[0]},eligible,new Map()).recommendationPrice,278);
});

test("百分比券保留逐件舍尾结果，折扣上限和固定减额只扣一次", async () => {
  sandbox.rules = new Map();
  const products = [19,101].map((amount,i)=>product(`RJ10000${i+1}`,amount));
  const result = await api.calculateCartPlans(products,[coupon({discount:30})]);
  assert.equal(result.singleQuote.discount,35);
  assert.deepEqual(Array.from(api.recommendationFinalPriceMap(result).values()),[14,71]);
  for (const cap of [coupon({discount:30,maxDiscount:23}),coupon({discount:23,discountType:"fixed"})]) {
    const capped = await api.calculateCartPlans(products,[cap]);
    assert.equal(capped.singleQuote.discount,23);
    if (cap.maxDiscount) assert.ok(capped.singleQuote.lines.every(line=>line.couponCapped));
    assert.equal(Array.from(api.recommendationFinalPriceMap(capped).values()).reduce((a,b)=>a+b,0),97);
  }
});

test("分单清单保留官方券名称，方便在结算页找到对应优惠券", async () => {
  sandbox.rules = new Map();
  const coupons = api.groupDealCoupons([{ coupon_id: "OFFICIAL-NAME", coupon_name: "指定作品 20%OFF（1回のみ）",
    discount_type: "rate", discount: 20, condition_type: "all", conditions: {} }]);
  const plan = await api.calculateCartPlans([product("RJ100001")], coupons);
  assert.equal(plan.currentPlan.orders[0].couponName, "指定作品 20%OFF（1回のみ）");
  assert.deepEqual(Array.from(plan.plannerCoupons[0].sourceCouponIds), ["OFFICIAL-NAME"]);
});

test("2000日元使用满1200减400精确得1600，25%券确实更低", () => {
  const item = product("RJ100001", 2000);
  const fixed = coupon({discountType:"fixed", discount:400, minSpend:1200});
  const onlyFixed = api.calculateBestReach(item, [fixed], null);
  assert.equal(onlyFixed.price, 1600);
  assert.equal(onlyFixed.singlePrice, 1600);
  const better = api.calculateBestReach(item, [fixed, coupon({id:"P25",discount:25})], null);
  assert.equal(better.singlePrice, 1500);
  assert.equal(better.bestCoupon.id, "P25");
  assert.equal(api.isSingleBuyOptimal(item, [fixed], null, onlyFixed), true);
});

test("未达满减门槛不伪造单件价，缺少金额明确保留", () => {
  const item = product("RJ100001", 385);
  const reach = api.calculateBestReach(item, [coupon({discountType:"fixed",discount:400,minSpend:1200})], null);
  assert.equal(reach.price, 385);
  assert.equal(reach.singlePrice, 385);
  assert.equal(reach.requiresSpend, 815);
});

test("未知范围及未知条件不会静默按全作品适用", () => {
  for (const raw of [
    {condition_type:""},
    {condition_type:"future_rule"},
    {condition_type:"all", conditions:{requires_membership:1}},
    {condition_type:"all", conditions:{post_condition:{count:"unknown"}}},
    {condition_type:"payment", conditions:{price_sum:[1000,2000]}},
  ]) {
    const normalized = api.normalizeDealCoupon({coupon_id:"UNKNOWN",discount_type:"rate",discount:99,...raw});
    assert.ok(normalized.ruleIssues.length > 0);
    assert.equal(api.couponMatchesDealProduct(normalized, product("RJ100001")), false);
  }
});

test("日语原作限定券不能自动用于中文译者SKU，同语言父商品可以", () => {
  const item = product("RJ200003",1000,{alternateIds:["RJ100001","RJ200002"],
    translationInfo:{original_workno:"RJ100001",parent_workno:"RJ200002"}});
  const onlyOriginal = coupon({conditionType:"id_all",productIds:["RJ100001"]});
  assert.equal(api.couponMatchesDealProduct(onlyOriginal,item),false);
  assert.equal(api.couponMatchesDealProduct({...onlyOriginal,productIds:["RJ200002"]},item),true);
});

test("官方有限使用次数按剩余量规划，耗尽券不进入组", () => {
  const raw = {coupon_id:"LIMIT",coupon_name:"有限次数",condition_type:"all",
    discount_type:"price",discount:100,is_multiple_use:true,
    limited_usage_limit:3,limited_usage_count:2};
  const groups = api.groupDealCoupons([raw]);
  assert.equal(groups[0].remainingUses,1);
  assert.equal(api.groupDealCoupons([{...raw,limited_usage_count:3}]).length,0);
});

test("多投放券保留社团和站点配对，不把范围不同的券使用次数合并", async () => {
  sandbox.rules = new Map();
  const raw = (id, maker, site) => ({coupon_id:id,coupon_name:id,
    discount_type:"price",discount:500,condition_type:"common",
    conditions:{maker_id:[maker],site_ids:[site]}});
  const coupons = api.groupDealCoupons([
    raw("X","1","girls"),raw("X","2","maniax"),
    raw("Y","1","maniax"),raw("Y","2","girls"),
  ]);
  assert.equal(coupons.length,2);
  const items = ["RJ100001","RJ100002"].map((id)=>
    product(id,1000,{makerId:"1",siteId:"girls"}));
  const result = await api.calculateCartPlans(items,coupons);
  assert.equal(result.currentBestTotal,1500);
  assert.equal(result.currentPlan.orders.filter((order)=>order.couponId).length,1);
});

test("相同复合范围的投放顺序和重复记录不影响语义归组", async () => {
  sandbox.rules = new Map();
  const raw = (id, maker, site) => ({coupon_id:id,coupon_name:id,
    discount_type:"price",discount:500,condition_type:"common",
    conditions:{maker_id:[maker],site_ids:[site]}});
  const coupons = api.groupDealCoupons([
    raw("X","1","girls"),raw("X","2","maniax"),
    raw("Y","2","maniax"),raw("Y","1","girls"),raw("Y","1","girls"),
  ]);
  assert.equal(coupons.length,1);
  assert.equal(coupons[0].remainingUses,2);
  const items = ["RJ100001","RJ100002"].map((id)=>
    product(id,1000,{makerId:"1",siteId:"girls"}));
  assert.equal((await api.calculateCartPlans(items,coupons)).currentBestTotal,1000);
});

test("不适用作品不得凑门槛，整单显示就绪也须全员适用", async () => {
  sandbox.rules = new Map();
  const items = [product("RJ100001"),product("RJ100002")];
  const restricted = coupon({conditionType:"id_all",productIds:["RJ100001"],minSpend:1500});
  const result = await api.calculateCartPlans(items,[restricted]);
  assert.equal(result.currentBestTotal,2000);
  assert.equal(result.currentPlan.orders[0].couponId,null);
  const options = api.buildDealCouponOptions([restricted],items[0],items);
  assert.equal(options[0].ready,false);
  assert.equal(options[0].incompatibleCount,1);
});

test("全员范围合法地分为活动单、20%券单和15%券单，每件恰好一次", async () => {
  sandbox.rules = new Map([["SET",{minCount:3,discountRate:60}]]);
  const items = ["RJ100001","RJ100002","RJ100003"].map((id)=>product(id,1000,{bulkbuyKey:"SET"}));
  items.push(product("RJ100004"),product("RJ100005"));
  const coupons = [coupon({id:"C20",conditionType:"id_all",productIds:["RJ100004"]}),
    coupon({id:"C15",discount:15,conditionType:"id_all",productIds:["RJ100005"]})];
  const result = await api.calculateCartPlans(items,coupons);
  assert.equal(result.currentBestTotal,2850);
  assert.equal(result.currentPlan.orders.length,3);
  assert.deepEqual(Array.from(result.currentPlan.orders.flatMap((o)=>o.lines.map((l)=>l.id))).sort(),items.map((p)=>p.id).sort());
  for (const order of result.currentPlan.orders.filter((o)=>o.couponId)) {
    assert.ok(order.lines.every((l)=>l.couponTarget));
  }
  assert.equal(result.orderPlans[1].orders.length,1);
  assert.equal(result.orderPlans[1].total,3200);
});

test("未经确认活动不能叠券，明确允许后才报价叠加", async () => {
  sandbox.rules = new Map([["SET",{minCount:3,discountRate:60}]]);
  const items = ["RJ100001","RJ100002","RJ100003"].map((id)=>product(id,1000,{bulkbuyKey:"SET"}));
  const unknown = await api.calculateCartPlans(items,[coupon({discount:50})]);
  assert.equal(unknown.currentBestTotal,1200);
  assert.ok(unknown.limitations.some((text)=>text.includes("叠加未经确认")));
  const confirmed = await api.calculateCartPlans(items,[coupon({discount:50,bulkStackable:true})]);
  assert.equal(confirmed.currentBestTotal,600);
});

test("达到活动条件会更贵时，无券作品也会拆单避免涨价", async () => {
  sandbox.rules = new Map([["SET",{minCount:3,discountRate:50}]]);
  const items = ["RJ100001","RJ100002","RJ100003"].map((id)=>product(id,100,{officialPrice:1000,bulkbuyKey:"SET"}));
  const result = await api.calculateCartPlans(items,[]);
  assert.equal(result.singleQuote.total,1500);
  assert.equal(result.currentBestTotal,300);
  assert.equal(result.currentPlan.orders.length,2);
});

test("同价优先少订单，有限券不重复使用", async () => {
  sandbox.rules = new Map();
  const result = await api.calculateCartPlans([product("A"),product("B")],
    [coupon({discountType:"fixed",discount:400,remainingUses:1,repeatable:true})]);
  assert.equal(result.currentBestTotal,1600);
  assert.equal(result.currentPlan.orders.length,1);
});

test("大规模诚实返回单笔方案；缺失价格阻止漏件计划", async () => {
  sandbox.rules = new Map();
  const large = await api.calculateCartPlans(Array.from({length:13},(_,i)=>product(`A${i}`)),[coupon()]);
  assert.equal(large.optimality,"single-order-only");
  assert.equal(large.currentBestTotal,10400);
  assert.equal(large.orderPlans[0].orders[0].lines.length,13);
  const missing = await api.calculateCartPlans([{id:"A"}],[]);
  assert.equal(missing.blocked,true);
  assert.equal(missing.orderPlans.length,0);
});

test("作品带活动标记但规则未知时阻止虚构可行分单", async () => {
  sandbox.rules = new Map();
  sandbox.rules.unknownReasons = new Map([["UNKNOWN","活动请求未成功"]]);
  const result = await api.calculateCartPlans([product("RJ100001",1000,{bulkbuyKey:"UNKNOWN"})],[coupon()]);
  assert.equal(result.blocked,true);
  assert.equal(result.orderPlans.length,0);
  assert.equal(result.currentBestTotal,null);
  assert.ok(result.limitations[0].includes("RJ100001"));
  assert.ok(result.limitations[0].includes("活动请求未成功"));
  const named = await api.calculateCartPlans([product("RJ100001",1000,{title:"夏日列车",bulkbuyKey:"UNKNOWN"})],[]);
  assert.match(named.limitations[0], /夏日列车/);
  assert.doesNotMatch(named.limitations[0], /RJ100001/);
});

test("官网只有合购对象标记时提示缺失编号，有普通直降的作品可独立计算", async () => {
  sandbox.rules = new Map();
  const work=product("RJ100004",800,{title:"夏日列车",officialPrice:1000,bulkbuyKey:""});
  const marked=await api.calculateCartPlans([{...work,bulkbuyMarked:true}],[]);
  assert.equal(marked.blocked,true);
  assert.match(marked.limitations[0],/夏日列车的合购编号未读到/);
  const regular=await api.calculateCartPlans([work],[]);
  assert.equal(regular.currentBestTotal,800);
});

test("已确认结束的活动可按普通平台现价规划", async () => {
  sandbox.rules = new Map();
  sandbox.rules.inactiveKeys = new Set(["ENDED"]);
  const result = await api.calculateCartPlans([product("RJ100001",1000,{bulkbuyKey:"ENDED"})],[coupon()]);
  assert.equal(result.blocked,undefined);
  assert.equal(result.currentBestTotal,800);
});

test("元数据缺价不能冒充免费；明确JPY零价仍合法", async () => {
  for (const raw of [{}, {price:null}, {price:""}, {price:"  "}, {currency_price:{JPY:{}}}]) {
    const item = api.normalizedMetadataProduct("RJ100001",raw);
    assert.equal(item.priceKnown,false);
    assert.equal((await api.calculateCartPlans([item],[])).blocked,true);
    assert.equal(Number.isFinite(api.calculateBestReach(item,[],null).singlePrice),false);
  }
  const free = api.normalizedMetadataProduct("RJ100001",{price:0});
  assert.equal(free.priceKnown,true);
  assert.equal((await api.calculateCartPlans([free],[])).currentBestTotal,0);
});

test("拼单比较相对于不加购最优总额的净支出，不要求有历史记录", async () => {
  sandbox.rules = new Map();
  const active = [product("RJ100001",1000)];
  const later = [product("RJ100002",200),product("RJ100003",300)];
  const recommendations = await api.buildBundleRecommendations(active,later,
    [coupon({discountType:"fixed",discount:400,minSpend:1200})],new Map(),active[0]);
  assert.ok(recommendations.length>0);
  const best = recommendations[0].alternatives[0];
  assert.equal(best.baselineTotal,1000);
  assert.equal(best.total,800);
  assert.equal(best.netAdditionalSpend,-200);
  assert.equal(best.added[0].id,"RJ100002");
  assert.equal(best.searchLimited,true);
});
