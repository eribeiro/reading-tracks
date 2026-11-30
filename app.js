
const state = {
  data:null, config:null, view:"papers", areas:new Set(), search:"",
  year:"", decade:"", era:"", lineage:"", venue:"", type:"", tag:"",
  researcher:"",
  grouping:"year", trackSorting:"name", expandedTracks:new Set(), visibleTracks:[], completed:new Set(), bookmarks:new Set()
};
const $ = id => document.getElementById(id);
const norm = v => (v ?? "").toString().normalize("NFD").replace(/\p{Diacritic}/gu,"").toLowerCase();
let resultsSummaryVisible=true;
const PROGRESS_KEY="readingtracks.progress.v1";
const BOOKMARKS_KEY="readingtracks.bookmarks.v1";
// The track whose slug is in the URL (#<slug>), or null. Remembered so that
// when Back removes the slug we know which journey to close.
let linkedTrack=null;

async function loadJson(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(`Failed to load ${path}: ${r.status}`);
  try { return await r.json(); }
  catch(e) { throw new Error(`Invalid JSON in ${path}: ${e.message}`); }
}
// Ranked full-text search (vendor/minisearch.js). Terms are normalized with
// norm() (lowercase, accents stripped); every word of the query must match
// (AND), each word also matches as a prefix ("consens" -> consensus), and
// words of 4+ characters tolerate small typos ("lamprt" -> lamport).
//
// Words joined by - / . ' & + ("I/O", "LSM-tree", "C++", "TLA+") are indexed
// both whole and as their parts, and a query word containing a joiner is
// searched whole. So the tag "I/O" is found by "I/O" without degrading into
// the one-letter prefixes "i" and "o", while "lsm tree" still matches by parts.
const SEARCH_WORD=/[\p{L}\p{N}]+(?:[-/.'’&+][\p{L}\p{N}]+)*\+*/gu;
function indexTokens(text) {
  const out=[];
  for (const [word] of String(text).matchAll(SEARCH_WORD)) {
    const parts=word.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    out.push(...parts);
    if(parts.length!==1||parts[0]!==word) out.push(word);
  }
  return out;
}
function queryTokens(text){return [...String(text).matchAll(SEARCH_WORD)].map(([word])=>word);}
const SEARCH_OPTIONS={prefix:true, fuzzy:term=>term.length>=4?0.2:0, combineWith:"AND", tokenize:queryTokens};
function makeIndex(docs,fields,boost,extract=(doc,field)=>doc[field]) {
  const index=new MiniSearch({
    fields,
    extractField:(doc,field)=>field==="id"&&!fields.includes("id")?doc.id:joinField(extract(doc,field)),
    tokenize:indexTokens,
    processTerm:term=>norm(term)||null,
    searchOptions:{...SEARCH_OPTIONS,boost},
  });
  index.addAll(docs);
  return index;
}
function tagsOf(papers){return [...new Set(papers.flatMap(p=>p.tags||[]))];}
// venues.json's descriptive `name` doesn't match papers' short venue strings (e.g.
// "ACM SIGCOMM" vs "SIGCOMM"), but its `id` does once hyphens become spaces (e.g.
// "usenix-atc" -> "USENIX ATC").
function venueKey(s){return String(s).toUpperCase().replace(/-/g," ");}
function joinField(v){return Array.isArray(v)?v.join(" "):v==null?"":String(v);}
function buildSearchIndexes() {
  const d=state.data;
  state.indexes={
    papers:makeIndex(d.papers,
      ["title","authors","tags","venue","areas","lineages","why_read","year"],
      {title:3,authors:2,tags:1.5,venue:1.5},
      (p,f)=>f==="lineages"?(p.lineages||[]).map(human):p[f]),
    // Researchers and venues have no tags of their own; they are searchable
    // by the tags of their papers, weighted low so names still rank first.
    researchers:makeIndex(d.researchers,["name","topics","areas","tags"],{name:3,tags:0.5},
      (r,f)=>f==="tags"?tagsOf((r.paper_ids||[]).map(paperById).filter(Boolean)):r[f]),
    venues:makeIndex(d.venues,["name","id","organization","tier","areas","tags"],{name:3,tags:0.5},
      (v,f)=>f==="tags"?tagsOf(d.papers.filter(p=>venueKey(p.venue)===venueKey(v.id))):v[f]),
    tracks:makeIndex(Object.keys(d.lineages).map(id=>({id})),["name"],{},(t)=>human(t.id)),
  };
}
// Scores for the current query, keyed by record id; null when there is no
// query. Cached per query so a render searches each index at most once.
const searchCache={query:null,results:{}};
function searchScores(kind) {
  const q=state.search.trim();
  if(!q) return null;
  if(searchCache.query!==q) { searchCache.query=q; searchCache.results={}; }
  return searchCache.results[kind]??=new Map(state.indexes[kind].search(q).map(r=>[r.id,r.score]));
}
// Best match first while searching; ties (and no query) fall back to `fallback`.
function byScore(kind,fallback) {
  const scores=searchScores(kind);
  return scores?(a,b)=>(scores.get(b.id)-scores.get(a.id))||fallback(a,b):fallback;
}
// Eras are declared in config.json as numeric year ranges (inclusive; either
// end may be omitted for open-ended eras) and derived per paper from `year`
// at render time, so relabeling/re-bucketing eras never requires touching
// paper data.
function eraOf(year) {
  for (const [key,e] of Object.entries(state.config.eras)) {
    if ((e.start===undefined || year>=e.start) && (e.end===undefined || year<=e.end)) return key;
  }
  return null;
}
function decadeOf(year) { return `${Math.floor(year/10)*10}s`; }

async function init() {
  try {
    const data_dir = "data";
    const [cfg,pd,rd,vd] = await Promise.all([
      loadJson("config.json"),
      loadJson(`${data_dir}/papers.json`),
      loadJson(`${data_dir}/researchers.json`),
      loadJson(`${data_dir}/venues.json`)
    ]);
    state.config=cfg;
    state.data={papers:pd.papers,paperMap:new Map(pd.papers.map(p=>[p.id,p])),lineages:pd.lineages,metadata:pd.metadata,researchers:rd.researchers,venues:vd.venues};
    buildSearchIndexes();
    loadProgress(); loadBookmarks();
    applyBranding(); wire(); populate(); render();
    openTrackFromHash();
  } catch(e) {
    $("results").innerHTML=`<div class="empty"><strong>Could not load the data files.</strong><br>${esc(e.message)}<br><br>Serve the folder over HTTP (e.g., python3 -m http.server), not via file://.</div>`;
    $("resultCount").textContent=`Error - ${e}`;
  }
}
function applyBranding() {
  const s=state.config.site||{};
  if(s.title) document.title=s.title;
  const desc=document.querySelector('meta[name="description"]');
  if(desc && s.tagline) desc.setAttribute("content",s.tagline);
  if($("siteTitle") && s.title) $("siteTitle").textContent=s.title;
  if($("siteTagline") && s.tagline) $("siteTagline").textContent=s.tagline;
  if($("authorLink")) {
    if(s.author_name) $("authorLink").textContent=s.author_name;
    if(s.author_url) $("authorLink").href=s.author_url;
  }
  if($("siteFooter") && s.footer) $("siteFooter").textContent=s.footer;
}
function wire() {
  $("search").addEventListener("input", e=>{state.search=e.target.value;render();});
  for (const id of ["year","decade","era","lineage","venue","type","tag","grouping"])
    $(id).addEventListener("change",e=>{state[id]=e.target.value;render();});
  $("trackSorting").addEventListener("change",e=>{state.trackSorting=e.target.value;render();});
  document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>{
    state.view=b.dataset.view; document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));
    if(state.view!=="lineages") clearTrackLink();
    render();
  }));
  window.addEventListener("hashchange",onHashChange);
  // Re-clicking a link to the track already in the URL fires no hashchange,
  // so route it here to still scroll to (and open) the track.
  document.addEventListener("click",e=>{
    const a=e.target.closest("a[data-track-link]");
    if(a && a.hash===location.hash) { e.preventDefault(); openTrackFromHash(); }
  });
  $("clearFilters").addEventListener("click", clearFilters);
  $("clearProgress").addEventListener("click",()=>{
    if(!state.completed.size) return;
    $("clearProgressDialog").showModal();
  });
  $("confirmClearProgress").addEventListener("click",()=>{
    state.completed.clear(); saveProgress(); render();
  });
  $("expandAllTracks").addEventListener("click",()=>{
    state.visibleTracks.forEach(name=>state.expandedTracks.add(name));
    render();
  });
  $("collapseAllTracks").addEventListener("click",()=>{
    state.visibleTracks.forEach(name=>state.expandedTracks.delete(name));
    clearTrackLink(); render();
  });
  $("linkedTrack").addEventListener("click",e=>{
    if(!e.target.closest("[data-unlink-track]")) return;
    closeLinkedTrack();
    requestAnimationFrame(()=>$("resultsSummary").focus({preventScroll:true}));
  });
  $("results").addEventListener("keydown",e=>{
    if(e.key!=="Escape" || !linkedTrack) return;
    if(!e.target.closest(`#${CSS.escape(trackDomId(linkedTrack))}`)) return;
    const name=linkedTrack;
    closeLinkedTrack();
    requestAnimationFrame(()=>document.querySelector(`[data-track-toggle="${CSS.escape(name)}"]`)?.focus());
  });
  $("results").addEventListener("click",e=>{
    const bookmark=e.target.closest("[data-paper-bookmark]");
    if(bookmark) {
      const id=bookmark.dataset.paperBookmark;
      state.bookmarks.has(id)?state.bookmarks.delete(id):state.bookmarks.add(id);
      saveBookmarks();
      if(state.view==="bookmarks") {
        render();
        requestAnimationFrame(()=>document.querySelector(`[data-paper-bookmark="${CSS.escape(id)}"]`)?.focus({preventScroll:true}));
      } else {
        const bookmarked=state.bookmarks.has(id);
        const paper=state.data.paperMap.get(id);
        bookmark.setAttribute("aria-pressed",String(bookmarked));
        bookmark.setAttribute("aria-label",bookmarked?`Remove bookmark from ${paper.title}`:`Bookmark ${paper.title}`);
        bookmark.innerHTML=bookmarkIcon(bookmarked);
        bookmark.closest(".paper-card")?.classList.toggle("is-bookmarked",bookmarked);
      }
      return;
    }
    const toggle=e.target.closest("[data-track-toggle]");
    if(toggle) {
      const name=toggle.dataset.trackToggle;
      state.expandedTracks.has(name)?state.expandedTracks.delete(name):state.expandedTracks.add(name);
      // Keep the URL pointing at the track whose journey was just opened, and
      // drop it when that track is closed. replaceState fires no hashchange.
      if(state.expandedTracks.has(name)) setTrackLink(name);
      else if(linkedTrack===name) clearTrackLink();
      render();
      requestAnimationFrame(()=>document.querySelector(`[data-track-toggle="${CSS.escape(name)}"]`)?.focus());
      return;
    }
    const view=e.target.closest("[data-track-papers]");
    if(view) jumpToPapersFor("lineage",view.dataset.trackPapers);
  });
  $("results").addEventListener("change",e=>{
    const checkbox=e.target.closest("[data-paper-complete]");
    if(!checkbox) return;
    const id=checkbox.dataset.paperComplete;
    checkbox.checked?state.completed.add(id):state.completed.delete(id);
    saveProgress(); render();
    requestAnimationFrame(()=>document.querySelector(`[data-paper-complete="${CSS.escape(id)}"]`)?.focus());
  });
  const summary=$("resultsSummary");
  const backToResults=$("backToResults");
  new IntersectionObserver(([entry])=>{
    resultsSummaryVisible=entry.isIntersecting;
    updateBackToResults();
  }).observe(summary);
  new ResizeObserver(updateScrollOffset).observe(document.querySelector(".controls"));
  window.addEventListener("resize",()=>{
    updateScrollOffset();
    updateBackToResults();
  });
  backToResults.addEventListener("click",e=>{
    // Scroll without navigating to #resultsSummary, which would drop the
    // track slug from the URL (and, via hashchange, close the linked track).
    e.preventDefault();
    summary.scrollIntoView({block:"start"});
    requestAnimationFrame(()=>summary.focus({preventScroll:true}));
  });
  updateScrollOffset();
}
function populate() {
  const areas=state.config.areas;
  $("areaFilters").innerHTML=areas.map(a=>`<button class="chip" data-area="${esc(a)}">${esc(a)}</button>`).join("");
  document.querySelectorAll("[data-area]").forEach(b=>b.addEventListener("click",()=>{
    const a=b.dataset.area; state.areas.has(a)?state.areas.delete(a):state.areas.add(a);
    b.classList.toggle("active",state.areas.has(a)); render();
  }));
  fill("year",[...new Set(state.data.papers.map(p=>p.year))].sort((a,b)=>b-a),x=>x);
  fill("decade",[...new Set(state.data.papers.map(p=>decadeOf(p.year)))].sort().reverse(),x=>x);
  fill("era",Object.keys(state.config.eras),k=>state.config.eras[k].label);
  fill("lineage",Object.keys(state.data.lineages).sort(),human);
  fill("venue",[...new Set(state.data.papers.map(p=>p.venue))].sort(),x=>x);
  fill("type",[...new Set(state.data.papers.map(p=>p.type))].sort(),human);
  fill("tag",[...new Set(state.data.papers.flatMap(p=>p.tags||[]))].sort((a,b)=>a.localeCompare(b)),x=>x);
}
function fill(id,values,label) {
  const s=$(id), first=s.options[0].outerHTML;
  s.innerHTML=first+values.map(v=>`<option value="${esc(v)}">${esc(label(v))}</option>`).join("");
}
function resetFilters() {
  state.areas.clear(); state.search=state.year=state.decade=state.era=state.lineage=state.venue=state.type=state.tag=state.researcher="";
  state.grouping="year"; state.trackSorting="name"; $("search").value=""; $("grouping").value="year"; $("trackSorting").value="name";
  for(const id of ["year","decade","era","lineage","venue","type","tag"]) $(id).value="";
  document.querySelectorAll(".chip").forEach(c=>c.classList.remove("active"));
}
function clearFilters() { resetFilters(); clearTrackLink(); render(); }
function switchToPapersView() {
  state.view="papers";
  document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x.dataset.view==="papers"));
}
function jumpToPapersFor(field,value) {
  resetFilters();
  state[field]=value;
  if(field==="venue") $("venue").value=value;
  switchToPapersView(); render();
}
function matchPaper(p) {
  if(state.areas.size && ![...state.areas].every(a=>(p.areas||[]).includes(a))) return false;
  if(state.year && String(p.year)!==state.year) return false;
  if(state.decade && decadeOf(p.year)!==state.decade) return false;
  if(state.era && eraOf(p.year)!==state.era) return false;
  if(state.lineage && !(p.lineages||[]).includes(state.lineage)) return false;
  if(state.venue && p.venue!==state.venue) return false;
  if(state.type && p.type!==state.type) return false;
  if(state.tag && !(p.tags||[]).includes(state.tag)) return false;
  if(state.researcher) {
    const r=state.data.researchers.find(x=>x.id===state.researcher);
    if(!r || !(r.paper_ids||[]).includes(p.id)) return false;
  }
  const scores=searchScores("papers");
  if(scores && !scores.has(p.id)) return false;
  return true;
}
function render() {
  if(!state.data) return;
  configureControls();
  $("groupingNav").hidden=true;
  $("groupingNav").innerHTML="";
  ({papers:renderPapers,bookmarks:renderBookmarks,researchers:renderResearchers,venues:renderVenues,lineages:renderLineages}[state.view])();
  active();
  requestAnimationFrame(updateBackToResults);
}
function configureControls() {
  const tracks=state.view==="lineages";
  document.querySelectorAll(".paper-only-filter").forEach(el=>el.hidden=tracks);
  $("trackSortingLabel").hidden=!tracks;
  $("expandAllTracks").hidden=!tracks;
  $("collapseAllTracks").hidden=true;
  $("clearProgress").hidden=!tracks;
  $("clearProgress").disabled=!state.completed.size;
  $("search").placeholder=tracks?"Search tracks or papers...":state.view==="bookmarks"?"Search bookmarked papers...":"Search title, author, tag, venue...";
}
function updateBackToResults() {
  const pageIsLong=document.documentElement.scrollHeight>window.innerHeight+200;
  $("backToResults").hidden=resultsSummaryVisible||!pageIsLong;
}
function updateScrollOffset() {
  const controls=document.querySelector(".controls");
  const offset=getComputedStyle(controls).position==="sticky"?controls.offsetHeight+12:24;
  document.documentElement.style.setProperty("--scroll-offset",`${offset}px`);
}
function renderPapers() {
  renderPaperCollection(state.data.papers.filter(matchPaper),"papers",empty());
}
function renderBookmarks() {
  const items=state.data.papers.filter(p=>state.bookmarks.has(p.id)).filter(matchPaper);
  const message=state.bookmarks.size?"No bookmarked papers match the current filters.":"No bookmarks yet. Use the bookmark button on a paper to save it here.";
  renderPaperCollection(items,"bookmarks",empty(message));
}
function renderPaperCollection(items,noun,emptyMarkup) {
  const newestFirst=(a,b)=>b.year-a.year||a.title.localeCompare(b.title);
  // Without grouping, a search lists the best matches first; year/decade
  // groups keep their usual newest-first order.
  items.sort(state.grouping==="none"?byScore("papers",newestFirst):newestFirst);
  const label=items.length===1?noun.slice(0,-1):noun;
  $("resultCount").textContent=`${items.length} ${label}`;
  if(!items.length){$("results").innerHTML=emptyMarkup;return;}
  if(state.grouping==="none") {$("results").innerHTML=items.map(card).join("");return;}
  const key=state.grouping;
  const groupKey=key==="year"?p=>p.year:p=>decadeOf(p.year);
  const groups=Map.groupBy ? Map.groupBy(items,groupKey) : items.reduce((m,p)=>{const k=groupKey(p);(m[k]??=[]).push(p);return m;},{});
  const entries=groups instanceof Map?[...groups.entries()]:Object.entries(groups);
  entries.sort((a,b)=>key==="year"?Number(b[0])-Number(a[0]):String(b[0]).localeCompare(String(a[0])));
  const nav=$("groupingNav");
  nav.hidden=false;
  nav.setAttribute("aria-label",`Jump to ${key}`);
  nav.innerHTML=`<span class="grouping-nav-label">${key==="year"?"Years":"Decades"}:</span><div class="grouping-nav-links">${entries.map(([g])=>`<a href="#${groupAnchor(key,g)}">${esc(g)}</a>`).join('<span class="grouping-nav-separator" aria-hidden="true">·</span>')}</div>`;
  $("results").innerHTML=entries.map(([g,ps])=>`<section id="${groupAnchor(key,g)}" class="year-group"><h2 class="year-heading">${esc(g)}</h2>${ps.map(card).join("")}</section>`).join("");
}
function groupAnchor(key,value){return `group-${key}-${String(value).replace(/[^a-zA-Z0-9_-]/g,"-")}`;}
function card(p) {
  const link=p.links?.paper?`<a href="${esc(p.links.paper)}" target="_blank" rel="noopener">paper ↗</a>`:"";
  const bookmarked=state.bookmarks.has(p.id);
  const bookmarkLabel=bookmarked?`Remove bookmark from ${p.title}`:`Bookmark ${p.title}`;
  return `<article class="card paper-card${bookmarked?" is-bookmarked":""}">
    <button class="bookmark-button" type="button" data-paper-bookmark="${esc(p.id)}" aria-pressed="${bookmarked}" aria-label="${esc(bookmarkLabel)}">${bookmarkIcon(bookmarked)}</button>
    <h2>${esc(p.title)}</h2>
    <div class="meta">${p.year} · ${esc(p.venue)} · ${esc((p.authors||[]).join(", "))}</div>
    <div class="badges">${(p.areas||[]).map(badge).join("")}${(p.tags||[]).map(badge).join("")}${badge(decadeOf(p.year))}${badge(p.difficulty)}${badge(`${p.reading_time_minutes} min`)}</div>
    <p>${esc(p.why_read||"")}</p>
    ${(p.lineages||[]).length?`<div class="meta">Tracks: ${(p.lineages||[]).map(human).join(" · ")}</div>`:""}
    ${link}
  </article>`;
}
function bookmarkIcon(bookmarked) {
  return `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6.75 3.75h10.5v16.5L12 16.7l-5.25 3.55V3.75Z"${bookmarked?' fill="currentColor"':' fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"'}/></svg>`;
}
function renderResearchers() {
  let xs=state.data.researchers;
  if(state.areas.size) xs=xs.filter(r=>[...state.areas].every(a=>(r.areas||[]).includes(a)));
  const scores=searchScores("researchers");
  if(scores) xs=xs.filter(r=>scores.has(r.id));
  xs=[...xs].sort(byScore("researchers",(a,b)=>a.name.localeCompare(b.name))); $("resultCount").textContent=`${xs.length} researchers`;
  $("results").innerHTML=xs.length?xs.map(r=>`<article class="card"><h2><button class="link-like" data-researcher="${esc(r.id)}">${esc(r.name)}</button></h2><div class="badges">${(r.areas||[]).map(badge).join("")}</div><p>${esc((r.topics||[]).join(" · "))}</p><div class="meta">${(r.paper_ids||[]).length} related papers</div></article>`).join(""):empty();
  document.querySelectorAll("[data-researcher]").forEach(b=>b.addEventListener("click",()=>jumpToPapersFor("researcher",b.dataset.researcher)));
}
function renderVenues() {
  let xs=state.data.venues;
  if(state.areas.size) xs=xs.filter(v=>[...state.areas].every(a=>(v.areas||[]).includes(a)));
  const scores=searchScores("venues");
  if(scores) xs=xs.filter(v=>scores.has(v.id));
  xs=[...xs].sort(byScore("venues",(a,b)=>a.name.localeCompare(b.name))); $("resultCount").textContent=`${xs.length} venues`;
  $("results").innerHTML=xs.length?xs.map(v=>`<article class="card"><h2><button class="link-like" data-venue="${esc(v.id)}">${esc(v.name)}</button></h2><div class="meta">${esc(v.organization)} · ${esc(v.tier)}</div><div class="badges">${(v.areas||[]).map(badge).join("")}</div></article>`).join(""):empty();
  document.querySelectorAll("[data-venue]").forEach(b=>b.addEventListener("click",()=>{
    // Match the venue id to papers' venue strings (see venueKey). Fall back to the raw id
    // (guaranteed no match) so a venue with no cataloged papers still yields a clean
    // "no results" instead of showing everything.
    const vid=b.dataset.venue;
    const match=[...new Set(state.data.papers.map(p=>p.venue))].find(v=>venueKey(v)===venueKey(vid));
    jumpToPapersFor("venue",match||vid);
  }));
}
function renderLineages() {
  let es=Object.entries(state.data.lineages);
  if(state.lineage) es=es.filter(([n])=>n===state.lineage);
  if(state.areas.size) es=es.filter(([,ids])=>{
    const areas=new Set(ids.flatMap(id=>paperById(id)?.areas||[]));
    return [...state.areas].every(area=>areas.has(area));
  });
  // A track matches when its name matches the query or any of its papers do.
  const trackScores=searchScores("tracks"), paperScores=searchScores("papers");
  if(trackScores) es=es.filter(([n,ids])=>trackScores.has(n)||ids.some(id=>paperScores.has(id)));
  es.sort(trackSort);
  state.visibleTracks=es.map(([name])=>name);
  updateTrackExpansionControls();
  $("resultCount").textContent=`${es.length} tracks`;
  const nav=$("groupingNav");
  if(es.length) {
    nav.hidden=false;
    nav.setAttribute("aria-label","Jump to track");
    nav.innerHTML=`<span class="grouping-nav-label">Tracks:</span><div class="grouping-nav-links">${es.map(trackNavLink).join('<span class="grouping-nav-separator" aria-hidden="true">·</span>')}</div>`;
  }
  $("results").innerHTML=es.length?es.map(trackCard).join(""):empty();
}
function updateTrackExpansionControls() {
  const total=state.visibleTracks.length;
  const expanded=state.visibleTracks.filter(name=>state.expandedTracks.has(name)).length;
  const expand=$("expandAllTracks"), collapse=$("collapseAllTracks");
  expand.disabled=!total;
  expand.hidden=Boolean(total)&&expanded===total;
  expand.textContent=expanded?"Expand remaining":"Expand all";
  collapse.hidden=!expanded;
  collapse.textContent=expanded===total?"Collapse all":"Collapse open";
}
function trackNavLink([name,ids]) {
  const s=trackStats(ids), title=human(name);
  if(s.complete===s.ps.length) {
    return `<a class="track-nav-link is-complete" href="#${trackSlug(name)}" data-track-link aria-label="${esc(`${title}, all ${s.ps.length} papers completed`)}"><span>${esc(title)}</span><span class="track-nav-status" aria-hidden="true">✓</span></a>`;
  }
  if(s.complete) {
    return `<a class="track-nav-link is-progress" href="#${trackSlug(name)}" data-track-link aria-label="${esc(`${title}, ${s.complete} of ${s.ps.length} papers completed`)}"><span>${esc(title)}</span><span class="track-nav-status" aria-hidden="true">${s.complete}/${s.ps.length}</span></a>`;
  }
  return `<a class="track-nav-link" href="#${trackSlug(name)}" data-track-link>${esc(title)}</a>`;
}
// A track's URL fragment: its id lowercased, with runs of other characters
// collapsed to single dashes (batch-to-Dataflow -> #batch-to-dataflow). The
// card's DOM id is prefixed so a slug can never collide with a page element id.
function trackSlug(name){return String(name).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"");}
function trackDomId(name){return `track-${trackSlug(name)}`;}
function trackFromHash() {
  if(!state.data) return null;
  let slug;
  try { slug=decodeURIComponent(location.hash.slice(1)).toLowerCase(); } catch { return null; }
  if(!slug) return null;
  return Object.keys(state.data.lineages).find(name=>trackSlug(name)===slug)||null;
}
// URL updates below use replaceState, which adds no history entry and fires
// no hashchange; only title/nav link clicks push a history entry.
function setTrackLink(name) {
  history.replaceState(null,"",`#${trackSlug(name)}`);
  linkedTrack=name;
}
function clearTrackLink() {
  if(trackFromHash()) history.replaceState(null,"",location.pathname+location.search);
  linkedTrack=null;
}
function closeLinkedTrack() {
  if(!linkedTrack) return;
  state.expandedTracks.delete(linkedTrack);
  clearTrackLink(); render();
}
function onHashChange() {
  if(trackFromHash()) { openTrackFromHash(); return; }
  // Back (or an edited URL) removed the slug: close that journey too, so the
  // page matches the URL.
  if(linkedTrack) { state.expandedTracks.delete(linkedTrack); linkedTrack=null; render(); }
}
function openTrackFromHash() {
  const name=trackFromHash();
  if(!name) return;
  linkedTrack=name;
  state.view="lineages";
  document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x.dataset.view==="lineages"));
  state.expandedTracks.add(name);
  render();
  if(!state.visibleTracks.includes(name)) { resetFilters(); render(); }
  requestAnimationFrame(()=>document.getElementById(trackDomId(name))?.scrollIntoView({block:"start"}));
}
function paperById(id){return state.data.paperMap.get(id);}
function trackPapers(ids){return ids.map(paperById).filter(Boolean);}
function trackStats(ids) {
  const ps=trackPapers(ids), years=ps.map(p=>p.year), total=ps.reduce((n,p)=>n+(p.reading_time_minutes||0),0);
  const difficulties=ps.reduce((m,p)=>{if(p.difficulty)m[p.difficulty]=(m[p.difficulty]||0)+1;return m;},{});
  const areas=[...new Set(ps.flatMap(p=>p.areas||[]))].sort();
  const complete=ps.filter(p=>state.completed.has(p.id)).length;
  return {ps,total,difficulties,areas,complete,minYear:Math.min(...years),maxYear:Math.max(...years)};
}
function trackSort(a,b) {
  const as=trackStats(a[1]), bs=trackStats(b[1]);
  if(state.trackSorting==="shortest") return as.total-bs.total||a[0].localeCompare(b[0]);
  if(state.trackSorting==="longest") return bs.total-as.total||a[0].localeCompare(b[0]);
  if(state.trackSorting==="progress") {
    const rank=s=>s.complete===s.ps.length?2:s.complete?0:1;
    return rank(as)-rank(bs)||(bs.complete/bs.ps.length)-(as.complete/as.ps.length)||a[0].localeCompare(b[0]);
  }
  return a[0].localeCompare(b[0]);
}
function formatDuration(minutes) {
  const hours=Math.floor(minutes/60), mins=minutes%60;
  return hours?`${hours}h${mins?` ${mins}m`:""}`:`${mins}m`;
}
function trackCard([name,ids]) {
  const s=trackStats(ids), expanded=state.expandedTracks.has(name);
  const years=s.minYear===s.maxYear?String(s.minYear):`${s.minYear}–${s.maxYear}`;
  const difficulty=["introductory","intermediate","advanced"].filter(key=>s.difficulties[key]).map(key=>`${s.difficulties[key]} ${key}`).join(" · ");
  const progressLabel=`${s.complete} of ${s.ps.length} papers completed`;
  const areas=s.areas.slice(0,4).map(badge).join("")+(s.areas.length>4?badge(`+${s.areas.length-4}`):"");
  const progressClass=s.complete===s.ps.length?" track-complete":s.complete?" track-in-progress":"";
  return `<article id="${trackDomId(name)}" class="card track-card${progressClass}">
    <div class="track-card-header">
      <div>
        <h2><a class="track-permalink" href="#${trackSlug(name)}" data-track-link title="Link to this track">${esc(human(name))}</a></h2>
        <div class="track-facts">${s.ps.length} papers <span aria-hidden="true">·</span> ${esc(years)} <span aria-hidden="true">·</span> ${esc(formatDuration(s.total))}</div>
        <div class="badges track-areas" aria-label="Areas">${areas}</div>
      </div>
      <button class="track-toggle" type="button" data-track-toggle="${esc(name)}" aria-expanded="${expanded}">${expanded?"Close journey":"View journey"}</button>
    </div>
    <div class="track-progress-row">
      <progress max="${s.ps.length}" value="${s.complete}" aria-label="${esc(progressLabel)}"></progress>
      <span>${esc(progressLabel)}</span>
    </div>
    <div class="track-difficulty"><strong>Difficulty:</strong> ${esc(difficulty)}</div>
    ${expanded?trackJourney(name,s.ps):""}
  </article>`;
}
function trackJourney(name,ps) {
  return `<div class="track-journey">
    <div class="track-journey-heading">
      <h3>Reading journey</h3>
      <button type="button" class="link-like track-paper-view" data-track-papers="${esc(name)}">View these papers</button>
    </div>
    <ol class="track-steps">${ps.map((p,i)=>trackStep(p,i)).join("")}</ol>
  </div>`;
}
function trackStep(p,index) {
  const done=state.completed.has(p.id), link=p.links?.paper?`<a href="${esc(p.links.paper)}" target="_blank" rel="noopener">Read paper ↗</a>`:"";
  return `<li class="track-step${done?" is-complete":""}">
    <span class="track-step-number" aria-hidden="true">${index+1}</span>
    <div class="track-step-content">
      <h4>${esc(p.title)}</h4>
      <div class="meta">${p.year} · ${esc(p.venue)} · ${esc(human(p.difficulty))} · ${esc(formatDuration(p.reading_time_minutes||0))}</div>
      <p>${esc(p.why_read||"")}</p>
      ${link}
    </div>
    <label class="completion-control"><input type="checkbox" data-paper-complete="${esc(p.id)}"${done?" checked":""}> <span>${done?"Completed":"Mark complete"}</span></label>
  </li>`;
}
function loadProgress() {
  try {
    const value=JSON.parse(localStorage.getItem(PROGRESS_KEY)||"[]");
    if(!Array.isArray(value)) return;
    const valid=new Set(state.data.papers.map(p=>p.id));
    state.completed=new Set(value.filter(id=>typeof id==="string"&&valid.has(id)));
  } catch(_) { state.completed=new Set(); }
}
function saveProgress() {
  try { localStorage.setItem(PROGRESS_KEY,JSON.stringify([...state.completed])); } catch(_) {}
}
function loadBookmarks() {
  try {
    const value=JSON.parse(localStorage.getItem(BOOKMARKS_KEY)||"[]");
    if(!Array.isArray(value)) return;
    const valid=new Set(state.data.papers.map(p=>p.id));
    state.bookmarks=new Set(value.filter(id=>typeof id==="string"&&valid.has(id)));
  } catch(_) { state.bookmarks=new Set(); }
}
function saveBookmarks() {
  try { localStorage.setItem(BOOKMARKS_KEY,JSON.stringify([...state.bookmarks])); } catch(_) {}
}
function active() {
  const ps=[];
  if(state.areas.size) ps.push([...state.areas].join(" + "));
  const keys=state.view==="lineages"?["lineage"]:["year","decade","era","lineage","venue","type","tag"];
  for(const k of keys) {
    if(!state[k]) continue;
    if(k==="era") ps.push(state.config.eras[state[k]].label);
    else if(k==="lineage"||k==="type") ps.push(human(state[k]));
    else ps.push(state[k]);
  }
  if(state.researcher) {
    const r=state.data.researchers.find(x=>x.id===state.researcher);
    if(r) ps.push(r.name);
  }
  if(state.search) ps.push(`“${state.search}”`);
  $("activeSummary").textContent=ps.length?`· ${ps.join(" · ")}`:"";
  const chip=$("linkedTrack"), showChip=state.view==="lineages" && !!linkedTrack;
  chip.hidden=!showChip;
  chip.innerHTML=showChip?`<a class="linked-track-label" href="#${trackSlug(linkedTrack)}" data-track-link title="Scroll to this track">Linked: ${esc(human(linkedTrack))}</a><button type="button" class="linked-track-remove" data-unlink-track aria-label="${esc(`Remove link to ${human(linkedTrack)} and close it`)}" title="Remove link"><span aria-hidden="true">✕</span></button>`:"";
}
function human(s){return String(s).replaceAll("-"," ").replace(/\b\w/g,c=>c.toUpperCase()).replace(/\b(Ai|Ml|Mlops|Oltp|Olap|Llm)\b/g,s=>({Ai:"AI",Ml:"ML",Mlops:"MLOps",Oltp:"OLTP",Olap:"OLAP",Llm:"LLM"})[s]);}
function badge(s){return `<span class="badge">${esc(s)}</span>`;}
function empty(message="No results for the current filters."){return `<div class="empty">${esc(message)}</div>`;}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
init();
