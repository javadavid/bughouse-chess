// bughouse hall backend — Cloudflare Pages Function + D1 (binding DB)
const BOTS=[["ryan_x",1260],["tom99",1150],["lily",1195],["nina",1215],["adam88",1405],["sophia",1245],["kate",1330],["lucas",1360],["chris_nz",1120],["ivy",1230],["yuki",1205],["max_akl",1385],["mia",1180],["leo",1290],["ava",1225],["noah",1340]];
const LEAGUE=[2,7,10];
function json(o,s=200){return new Response(JSON.stringify(o),{status:s,headers:{"content-type":"application/json","cache-control":"no-store"}})}
async function init(db){
 await db.batch([
  db.prepare("CREATE TABLE IF NOT EXISTS tables_state(id INTEGER PRIMARY KEY,status TEXT,state_json TEXT,version INTEGER DEFAULT 0,host TEXT,updated_at INTEGER)"),
  db.prepare("CREATE TABLE IF NOT EXISTS seats(table_id INTEGER,seat_ix INTEGER,player_id TEXT,name TEXT,kind TEXT,rating INTEGER,heartbeat INTEGER,PRIMARY KEY(table_id,seat_ix))"),
 ]);
 for(let i=1;i<=12;i++){
  const league=LEAGUE.includes(i);
  await db.prepare("INSERT OR IGNORE INTO tables_state(id,status,state_json,version,updated_at) VALUES(?,?,?,?,?)")
    .bind(i,league?"league":"empty",league?JSON.stringify({round:1,move:6,wins:[0,0,0,0]}):null,0,Date.now()).run();
  if(league){
   for(let s=0;s<4;s++){const b=BOTS[(LEAGUE.indexOf(i)*4+s)%BOTS.length];
    await db.prepare("INSERT OR IGNORE INTO seats VALUES(?,?,?,?,?,?,?)").bind(i,s,"bot-"+b[0],b[0],"bot",b[1],Date.now()).run();}
  }
 }
 // stale human seats >90s: free table (overwrite, no accumulation)
 const cut=Date.now()-90000;
 const stale=await db.prepare("SELECT DISTINCT table_id FROM seats WHERE kind='human' AND heartbeat<?").bind(cut).all();
 for(const r of stale.results){
   if(LEAGUE.includes(r.table_id))continue;
   await db.prepare("DELETE FROM seats WHERE table_id=?").bind(r.table_id).run();
   await db.prepare("UPDATE tables_state SET status='empty',state_json=NULL,host=NULL,version=version+1 WHERE id=?").bind(r.table_id).run();
 }
}
async function hall(db){
 const t=await db.prepare("SELECT * FROM tables_state ORDER BY id").all();
 const s=await db.prepare("SELECT * FROM seats ORDER BY table_id,seat_ix").all();
 return {tables:t.results.map(x=>({id:x.id,status:x.status,version:x.version,host:x.host,
   state:x.state_json?JSON.parse(x.state_json):null,
   seats:s.results.filter(y=>y.table_id===x.id).map(y=>({seat:y.seat_ix,playerId:y.player_id,name:y.name,kind:y.kind,rating:y.rating}))}))};
}
export async function onRequest(ctx){
 const db=ctx.env.DB; if(!db)return json({error:"no_db_binding",hint:"Bind D1 as DB"},500);
 await init(db);
 const url=new URL(ctx.request.url), path=url.pathname;
 if(ctx.request.method==="GET")return json(await hall(db));
 const b=await ctx.request.json().catch(()=>({}));
 if(path.endsWith("/sit")){
  const {playerId,name,table,seat}=b;
  if(LEAGUE.includes(table))return json({error:"league_table"},400);
  const taken=await db.prepare("SELECT player_id FROM seats WHERE table_id=? AND seat_ix=?").bind(table,seat).first();
  if(taken&&taken.player_id!==playerId)return json({error:"seat_taken"},409);
  await db.prepare("DELETE FROM seats WHERE player_id=? AND kind='human'").bind(playerId).run();
  await db.prepare("INSERT OR REPLACE INTO seats VALUES(?,?,?,?,?,?,?)").bind(table,seat,playerId,name||"david","human",1500,Date.now()).run();
  // fill other seats with bots so game starts; state overwritten in place
  const cur=await db.prepare("SELECT * FROM tables_state WHERE id=?").bind(table).first();
  for(let s=0;s<4;s++){if(s===seat)continue;
    const ex=await db.prepare("SELECT player_id FROM seats WHERE table_id=? AND seat_ix=?").bind(table,s).first();
    if(!ex){const bot=BOTS[(table*4+s)%BOTS.length];
      await db.prepare("INSERT INTO seats VALUES(?,?,?,?,?,?,?)").bind(table,s,"bot-"+bot[0]+"-"+table,bot[0],"bot",bot[1],Date.now()).run();}}
  if(!cur.host||cur.status!=="playing")
    await db.prepare("UPDATE tables_state SET status='playing',host=?,version=version+1,updated_at=? WHERE id=?").bind(playerId,Date.now(),table).run();
  return json(await hall(db));
 }
 if(path.endsWith("/leave")){
  await db.prepare("DELETE FROM seats WHERE player_id=? AND kind='human'").bind(b.playerId).run();
  const t=await db.prepare("SELECT * FROM tables_state WHERE host=?").bind(b.playerId).first();
  if(t&&!LEAGUE.includes(t.id)){
    const humans=await db.prepare("SELECT COUNT(*) c FROM seats WHERE table_id=? AND kind='human'").bind(t.id).first();
    if(!humans.c){await db.prepare("DELETE FROM seats WHERE table_id=?").bind(t.id).run();
      await db.prepare("UPDATE tables_state SET status='empty',state_json=NULL,host=NULL,version=version+1 WHERE id=?").bind(t.id).run();}
  }
  return json(await hall(db));
 }
 if(path.endsWith("/state")){ // overwrite single row per table
  const cur=await db.prepare("SELECT version FROM tables_state WHERE id=?").bind(b.table).first();
  if(b.version!=null&&cur&&b.version<cur.version)return json({error:"stale",version:cur.version},409);
  await db.prepare("UPDATE tables_state SET state_json=?,version=version+1,updated_at=? WHERE id=?")
    .bind(JSON.stringify(b.state),Date.now(),b.table).run();
  await db.prepare("UPDATE seats SET heartbeat=? WHERE player_id=?").bind(Date.now(),b.playerId).run();
  const v=await db.prepare("SELECT version FROM tables_state WHERE id=?").bind(b.table).first();
  return json({ok:true,version:v.version});
 }
 if(path.endsWith("/heartbeat")){
  await db.prepare("UPDATE seats SET heartbeat=? WHERE player_id=?").bind(Date.now(),b.playerId).run();
  return json(await hall(db));
 }
 return json({error:"not_found"},404);
}
