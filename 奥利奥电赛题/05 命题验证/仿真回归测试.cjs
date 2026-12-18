// Offline verification. No packages required. Reads the same rules embedded in the local demonstration.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const html=fs.readFileSync(path.join(__dirname,'../04 网页仿真/奥利奥搬运仿真.html'),'utf8');
const engine=html.split('<script>')[1].split('</script>')[0];
const {mission,points}=require('node:vm').runInNewContext(engine+'\n;({mission,points})',Object.create(null));
let scenarios=0,bounds=0;
const cases=[['标准',{},100],['停车 50',{park:50},100],['停车 51',{park:51},95],['停车 150',{park:150},95],['停车 151',{park:151},10],['丢失目标',{mode:'blind'},25],['模拟未闭锁',{mode:'miss'},35],['捕获偏差 14',{bias:14},35],['偏差超 50',{bias:55},29],['低飞',{mode:'low'},55],['模拟触网',{mode:'dq'},0],['落点 100',{landing:100},100],['落点 101',{landing:101},95],['落点 200',{landing:200},95],['落点 201',{landing:201},90],['落点 300',{landing:300},90],['落点 301',{landing:301},65],['等待 20',{wait:20},96],['等待 50',{wait:50},93],['等待 90',{wait:90},65]];
for(let [name,c,expected] of cases){
 const job=mission(c),f=job.frames.at(-1);assert.equal(f.total,expected,name);scenarios++;
 console.log(name,f.t,expected,f.total);
 for(let [i,k] of job.frames.entries()){assert.equal(k.t,i/20);assert.ok(k.t<=120&&k.g.h>=0&&k.a.h>=0&&k.a.h<=1500);assert.ok(k.total<=100&&k.total>=0);if(k.locked){assert.ok(Math.abs(k.a.h-k.g.h-54)<.01);assert.equal(k.g.x,k.a.x);assert.equal(k.g.y,k.a.y)}}
 if(name==='标准'){
 assert.equal(f.t,36.5);assert.equal(f.n.min,300);assert.equal(f.n.d,65);
 const frames=job.frames;
 assert.equal(frames[0].a.y,3200);assert.equal(frames[0].g.x,600);
 for(let i=120;i<=160;i++)assert.equal(frames[i].g.x,2030);
 for(let i=180;i<=220;i++)assert.equal(frames[i].a.h,700);
 for(let i=430;i<=470;i++)assert.ok(frames[i].g.h>=100&&frames[i].g.x<=2150);
 for(let i=690;i<=730;i++)assert.equal(frames[i].g.h,0)
 }
}
const clean=mission({}).frames.at(-1).n;
for(let [field,i,pairs] of [
 ['T',8,[[45,10],[45.01,6],[75,6],[75.01,3],[120,3],[120.01,0]]],
 ['d',7,[[100,10],[100.01,5],[200,5],[200.01,0]]],['d',6,[[300,15],[300.01,0]]],
 ['min',5,[[99.99,0],[100,10]]],['delta',2,[[50,10],[50.01,4]]],
 ['e',9,[[50,5],[50.01,0]]],['e',0,[[150,10],[150.01,0]]]
])for(const [v,r] of pairs){assert.equal(points({...clean,[field]:v})[i],r);bounds++}
console.log('PASS   scenarios =',scenarios,'   boundaries =',bounds)

