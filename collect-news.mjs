import fs from 'node:fs/promises';
import { XMLParser } from 'fast-xml-parser';

const root = process.cwd();
const config = JSON.parse(await fs.readFile(`${root}/sources.json`, 'utf8'));
const parser = new XMLParser({ignoreAttributes:false, attributeNamePrefix:'@_', textNodeName:'#text', isArray:(name)=>['item','entry','link','category'].includes(name)});
const clean = v => String(v ?? '').replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const norm = s => clean(s).toLowerCase().replace(/[ً-ٟـ]/g,'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه').replace(/[ىي]/g,'ي').replace(/[^\p{L}\p{N} ]/gu,' ').replace(/\s+/g,' ').trim();
const tokens = s => new Set(norm(s).split(' ').filter(x=>x.length>2));
function similarity(a,b){ const A=tokens(a), B=tokens(b); if(!A.size||!B.size)return 0; let n=0; for(const x of A)if(B.has(x))n++; return n/(A.size+B.size-n); }
const operational = /(مواقع.{0,12}(القوات|الجيش|الدعم)|تمركز.{0,12}(القوات|الجيش|الدعم)|تحركات.{0,12}(القوات|الجيش|الدعم)|تعزيزات.{0,12}(عسكري|قوات)|انتشار.{0,12}(القوات|عسكري)|محور.{0,12}(هجوم|قتال|عسكري)|خطوط.{0,8}إمداد|مسارات.{0,8}(هجوم|قوات)|عدد.{0,8}(الجنود|المقاتلين)|أسلحة.{0,8}(القوات|الدعم)|إحداثيات)/i;
const feeds = config.feeds ?? [];
const cutoff = Date.now() - (config.settings.maxAgeDays ?? 14)*86400000;
const found=[];
for (const feed of feeds) {
  if(!feed.url || !/^https:\/\//i.test(feed.url)) continue;
  try {
    const res=await fetch(feed.url,{headers:{'user-agent':'ControlMapNewsMonitor/1.0'},signal:AbortSignal.timeout(15000)});
    if(!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml=await res.text(); const obj=parser.parse(xml);
    const channel=obj.rss?.channel ?? obj.feed ?? {};
    const entries=channel.item ?? channel.entry ?? [];
    for(const e of entries.slice(0,config.settings.maxItemsPerFeed ?? 30)){
      const title=clean(e.title?.['#text'] ?? e.title);
      const description=clean(e.description ?? e.summary ?? e.content ?? '');
      const link=Array.isArray(e.link) ? (e.link.find(x=>x['@_rel']==='alternate')?.['@_href'] ?? e.link[0]?.['@_href'] ?? e.link[0]?.['#text']) : (e.link?.['@_href'] ?? e.link);
      const rawDate=e.pubDate ?? e.published ?? e.updated;
      const parsedDate=rawDate ? new Date(rawDate) : new Date();
      if(Number.isNaN(parsedDate.getTime())) continue;
      const date=parsedDate.toISOString();
      if(!title || !link || !/^https:\/\//i.test(String(link)) || parsedDate.getTime()<cutoff) continue;
      const text=`${title} ${description}`;
      if(operational.test(text)) continue; // لا نجمع التفاصيل العملياتية العسكرية الحالية
      const keywords=config.settings.sudanKeywords ?? [];
      if(!keywords.some(k=>norm(text).includes(norm(k)))) continue;
      found.push({title,description:description.slice(0,500),url:String(link),publishedAt:date,source:feed.name ?? new URL(feed.url).hostname,sourceUrl:feed.url});
    }
  } catch(err) { console.warn(`Feed failed: ${feed.name ?? feed.url}: ${err.message}`); }
}
found.sort((a,b)=>new Date(b.publishedAt)-new Date(a.publishedAt));
const groups=[];
for(const item of found){
  let group=groups.find(g=>g.items.every(x=>similarity(x.title,item.title)>=(config.settings.similarityThreshold ?? .42)));
  if(!group){group={id:`n${groups.length+1}`,items:[]};groups.push(group)}
  if(!group.items.some(x=>x.url===item.url))group.items.push(item);
}
const articles=groups.map(g=>{
  const first=g.items[0];
  return {id:g.id,title:first.title,summary:first.description,publishedAt:first.publishedAt,
    sources:g.items.map(x=>({name:x.source,url:x.url,publishedAt:x.publishedAt})),
    comparison:{sourceCount:new Set(g.items.map(x=>x.source)).size,
      status:new Set(g.items.map(x=>x.source)).size>=2?'تغطية متقاطعة — لا تعني تأكيد صحة الخبر':'مصدر واحد — يحتاج إلى تحقق'},
    verification:'unverified',mapEligible:false};
});
const out={generatedAt:new Date().toISOString(),feedCount:feeds.length,articleCount:articles.length,articles,
  note:'التجميع والمقارنة آليان. تعدد المصادر لا يثبت صحة الخبر. لا تُحوّل هذه الأخبار تلقائياً إلى مناطق سيطرة أو نقاط على الخريطة.'};
await fs.writeFile(`${root}/news.json`,JSON.stringify(out,null,2)+'\n');
console.log(`Saved ${articles.length} grouped articles from ${feeds.length} feeds.`);
