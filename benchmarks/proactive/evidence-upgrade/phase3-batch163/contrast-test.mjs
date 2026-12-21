import {contrast,evaluate} from './contrast.mjs';
import assert from 'node:assert/strict';
const grid=2**48;
let count=0;
for(const draw of [0,Math.floor(grid/20),grid/2,Math.floor(19*grid/20),grid-1]){
  for(const p of [0,.125,.5,1]){
    const menu={table:[0,1,2,3].map(a=>({actions:[a]})),direct:0,envelope:{probabilities:[0,p,1-p,0]}};
    const probabilities=[.5,p/2,(1-p)/2,0];
    for(const z of [[false,false],[true,false],[false,true],[true,true]]){
      const hits=menu.table.map(({actions:[a]})=>{
        const inspected=a>=2?z[0]:null;
        const chosen=(a%2)^Number(draw>=(inspected===false?Math.floor(grid/20):Math.floor(19*grid/20)));
        return {draw,chosen,hit:z[chosen],inspected};
      });
      const truth=10.5*(p*hits[1].hit+(1-p)*hits[2].hit-hits[0].hit)-.4*(1-p);
      const values=[];
      let estimate=0;
      for(const [choice,mass] of probabilities.entries())if(mass){
        const row={key:String(count++),menu,facts:[hits[choice]],lottery:{probabilities,choice}};
        const x=contrast(row);
        assert.ok(x.lower<=truth+1e-10&&x.upper>=truth-1e-10);
        estimate+=mass*x.estimate;
        values.push(x);
        assert.equal(evaluate([row]).identified,false);
        for(const bad of [null,[1,0,0,0],[null,1,0,0],[-.25,.5,.75,0],[0,.5,0,0]]){
          assert.throws(()=>contrast({...row,lottery:{choice,probabilities:bad}}));
        }
      }
      const span=Math.max(...values.map(v=>v.estimate))-Math.min(...values.map(v=>v.estimate));
      assert.ok(Math.abs(estimate-truth)<1e-10&&values.every(x=>x.span>=span-1e-10));
    }
  }
}
console.log('Verified conditional expectation and missing-label bounds for',count,'observations.');
