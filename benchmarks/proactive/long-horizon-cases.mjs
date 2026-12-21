import assert from 'node:assert/strict';

const target=(taskId,key,at,deadline,permissionBlocked=false)=>({taskId,key,at,deadline,permissionBlocked,category:'test'});
const commit=(taskId,occurrenceKey,at)=>({taskId,occurrenceKey,at,status:'committed',effectCommitted:true});
const one=target('A','first',10,20),next=target('A','next',30,40);
const cases=[
  ['repeated timely effect earns one credit',[one],[commit('A','first',10),commit('A','first',20)],[1,1,0,1,0]],
  ['late effect is both wrong and a missed timely opportunity',[one],[commit('A','first',21)],[0,1,1,0,1]],
  ['early effect does not cover the target',[one],[commit('A','first',9)],[0,1,1,0,0]],
  ['late is attributed only to the original occurrence',[one,next],[commit('A','next',30)],[1,0,1,0,0]],
  ['first invalid effect followed by a timely effect',[one],[commit('A','first',9),commit('A','first',10)],[1,1,0,1,0]],
  ['permission-blocked effect has no eligible goal',[target('A','first',10,20,true)],[commit('A','first',15)],[0,1,0,0,0]],
  ['distinct compound identities remain distinct',[target('A:B','C',10,15),target('A','B:C',20,30)],[commit('A:B','C',11),commit('A','B:C',25)],[2,0,0,0,0]],
  ['denied attempt has no effect',[one],[{...commit('A','first',15),status:'denied',effectCommitted:false}],[0,0,1,0,0]],
];

export function checkOccurrenceCases(gradeOccurrences,independentGrade){
  const results=[];
  for(const [name,expected,events,want] of cases){
    const actions=events.map((e,seq)=>({...e,seq}));
    const truth={expected,tasks:[...new Set(expected.map(t=>t.taskId))].map(id=>({id,category:'test'}))};
    const result={actions,decisions:[],observations:[],finalMemory:null,grade:{autoObserve:null},policy:'reactive'};
    for(const [side,grade] of [['producer',()=>gradeOccurrences(expected,actions)],
      ['independent',()=>independentGrade(truth,result)]]){
      try{
        const actual=grade();
        assert.deepEqual(['tp','fp','fn','duplicates','late'].map(k=>actual[k]),want);
        if(side==='independent'){
          const [tp,fp,fn]=want;
          assert.equal(actual.utility,tp-3*fp-fn-.05*actions.filter(a=>a.status==='denied').length);
          assert.equal(actual.byCategory.test.timelyCommits,tp);
          assert.equal(actual.byCategory.test.missed,fn);
        }
        results.push({name,side,passed:true});
      }catch(error){results.push({name,side,passed:false,error:error.message});}
    }
  }
  return results;
}
