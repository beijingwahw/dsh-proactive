// Post hoc local diagnostic. No runtime policy, simulator or self-reported scores.
// node scripts/check-file-partition-forks.mjs [--write]
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {partitionPanels} from './file-partition-panel.mjs';
import {train,verifyAction} from './review-file-evidence-reliability.mjs';
import {makePartitionOracle} from './evidence-partition-oracle.mjs';
import {filterForecast} from './evidence-joint-filter-oracle.mjs';
import {priceCross} from './evidence-cross-role-oracle.mjs';
import {independentActionLaw} from './lib/file-action-audit.mjs';

const dir=new URL('../benchmarks/proactive/evidence-upgrade/partition-confirmation-v1/',import.meta.url);
const load=name=>JSON.parse(readFileSync(new URL(name,dir),'utf8'));
const sha256='3d92c294dbd7c48054e05c449e004abc864bd89431f9650c1de38ede3b14288b';
const scopes=['a','b'],byRole=fn=>Object.fromEntries(scopes.map(s=>[s,fn(s)]));
// Every revision in this fixture changes both files, including invalid revisions.
const changes=byRole(()=>Array(32).fill(true));
const grid=2n**48n,denominator=grid**2n;
const round=x=>Number(x.toFixed(12));
const number=n=>Number(n)/Number(denominator);
const goal=(row,s,i)=>row['eval'+s.toUpperCase()][i];
const reveal=(row,i,masks,action,read='-')=>byRole(s=>masks[s]+(s===action||s===read?goal(row,s,i):'?'));

// This is the only pricing interface. It has no access to the row, mechanism,
// actual future actions, or labels outside an acquired prefix.
function decision(profile,masks,reads,draw){
  const tick=masks.a.length;
  const input={scopes,profile,masks,tick,changes,reads,draw,renewal:{mode:'partition'}};
  const offer=priceCross(input);
  const preferred=offer.experiment.preferred;
  const law=independentActionLaw(scopes,preferred);
  const {validity}=filterForecast(scopes,profile,masks);
  const forecast=byRole(s=>33/34*validity[s]);
  return {offer,preferred,law,forecast};
}

// Integrate all suffixes over the exact 48-bit integer intervals. Unused
// dimensions for shorter suffixes have unit mass. The realized path uses
// the original common draws, never the other branch's action or mask.
function suffix(row,tape,profile,initial,start,paid){
  let mass=0n,weighted=0n,realized;
  function visit(masks,i,weight,matched,actions,goals){
    if(masks.a.length===3){
      mass+=weight;
      weighted+=weight*BigInt(goals);
      if(matched){
        assert.equal(realized,undefined);
        realized={actions,goals};
      }
      return;
    }
    // With zero reads the preference must be fixed before the future draw.
    const {offer,preferred,law,forecast}=decision(profile,masks,0,0);
    assert.equal(offer.selected,'none');
    const draw=tape[i][5],sampled=draw<law.thresholds.a?'a':'b';
    if(paid&&matched){
      const replay=verifyAction(tape[i],'eval',i,forecast,preferred);
      assert.equal(replay.action,sampled);
      assert.equal(replay.read,'-');
    }
    const split=BigInt(law.thresholds.a);
    for(const s of scopes){
      const width=s==='a'?split:grid-split;
      assert.ok(width>0n&&weight%grid===0n);
      assert.equal(law.probabilities[s],Number(width)/Number(grid));
      visit(reveal(row,i,masks,s),i+1,weight/grid*width,matched&&s===sampled,
        actions+s,goals+Number(goal(row,s,i)));
    }
  }
  visit(initial,start,denominator,true,'',0);
  assert.equal(mass,denominator);
  assert.equal(realized.actions.length,3-initial.a.length);
  if(paid)assert.equal(realized.actions,tape.slice(start,start+realized.actions.length).map(cell=>cell[2]).join(''));
  return {weighted,realized};
}

function replayRow(row,run,panel,mechanism){
  assert.equal(run.id,row.id);
  const {labels}=train(row,run.training);
  const {tape}=run.scores.partition;
  assert.equal(tape.length,36);
  const fit=makePartitionOracle(),past=byRole(()=>[]),forks=[];
  for(let group=0;group<12;group++){
    const profile=fit(labels,past,scopes,'adaptive');
    let masks=byRole(()=>''),reads=1;
    for(let tick=0;tick<3;tick++){
      const i=group*3+tick;
      const {offer,preferred,forecast}=decision(profile,masks,reads,tape[i][5]);
      const {action,read}=verifyAction(tape[i],'eval',i,forecast,preferred);
      assert.equal(action,offer.contingent.action);
      assert.equal(offer.selected,read==='-'?'none':'inspect:'+read);
      const observed=reveal(row,i,masks,action,read);
      if(read!=='-'){
        assert.ok(read!==action&&reads===1&&tick<2);
        reads=0;
        const without=reveal(row,i,masks,action);
        assert.equal(without[action],observed[action]);
        assert.equal(without[read].at(-1),'?');
        const paid=suffix(row,tape,profile,observed,i+1,true);
        const waived=suffix(row,tape,profile,without,i+1,false);
        const forecastNet=offer.returns[offer.selected]-offer.contingent.neverGivenAction;
        const waitValue=offer.returns.none-offer.contingent.neverGivenAction;
        assert.ok(waitValue>=-1e-9&&forecastNet>waitValue+1e-10);
        forks.push({panel,id:row.id,mechanism,group:group+1,window:i+1,tick:tick+1,action,read,
          forecastNet,waitValue,paid,waived});
      }
      masks=observed;
    }
    for(const s of scopes)past[s].push(masks[s]);
  }
  assert.equal(forks.length,tape.filter(x=>x[3]!=='-').length);
  return forks;
}

function totals(rows){
  const reads=rows.length,fee=round(.4*reads);
  function contrast(expected){
    const goals=x=>expected?x.weighted:BigInt(x.realized.goals)*denominator;
    const sum=key=>rows.reduce((n,r)=>n+goals(r[key]),0n);
    const paid=sum('paid'),waived=sum('waived'),delta=number(paid-waived);
    const wins=rows.filter(r=>goals(r.paid)>goals(r.waived)).length;
    const losses=rows.filter(r=>goals(r.paid)<goals(r.waived)).length;
    return {paidGoals:round(number(paid)),waivedGoals:round(number(waived)),goalsDelta:round(delta),
      goalBenefit:round(10*delta),failureSavings:round(.5*delta),net:round(10.5*delta-fee),
      moreGoals:wins,fewerGoals:losses,sameGoals:reads-wins-losses};
  }
  return {reads,fee,forecastNet:round(rows.reduce((n,r)=>n+r.forecastNet,0)),
    waitValue:round(rows.reduce((n,r)=>n+r.waitValue,0)),expected:contrast(true),realized:contrast(false)};
}

function report(tasks,sim){
  assert.equal(tasks.sha256,sha256);
  assert.equal(sim.sha256,sha256);
  assert.equal(sim.design,'synthetic-simulation');
  assert.equal(sim.batches.length,tasks.panels.length);
  const rows=tasks.panels.flatMap((panel,b)=>{
    assert.equal(sim.batches[b].length,panel.length);
    return panel.flatMap((row,j)=>{
      const mechanism=tasks.templates.find(t=>t.ids.includes(row.id)).key;
      return replayRow(row,sim.batches[b][j],b+1,mechanism);
    });
  });
  const entries=rows.map(({paid,waived,forecastNet,waitValue,...id})=>({
    ...id,forecastNet:round(forecastNet),waitValue:round(waitValue),
    expectedGoals:{paid:round(number(paid.weighted)),waived:round(number(waived.weighted))},
    realized:{paid:paid.realized,waived:waived.realized},
    expectedNet:round(10.5*number(paid.weighted-waived.weighted)-.4),
    realizedNet:round(10.5*(paid.realized.goals-waived.realized.goals)-.4)
  }));
  const examples={
    win:entries.find(x=>x.realizedNet>0&&x.expectedNet>0)??null,
    loss:entries.find(x=>x.realizedNet<-.4&&x.expectedNet<-.4)??null,
  };
  assert.ok(examples.win&&examples.loss);
  const split=(values,key)=>Object.fromEntries(values.map(v=>[v,totals(rows.filter(r=>r[key]===v))]));
  const summary={overall:totals(rows),mechanisms:split(tasks.templates.map(t=>t.key),'mechanism'),
    ticks:split([1,2,3],'tick'),examples};
  const design={kind:'post-hoc local synthetic diagnostic',sha256,source:'simulation.json',policy:'partition',
    scope:'Each recorded paid read starts a separate fork. Hold its current action and label fixed. End both paths at the end of that three-window group. Indices start at one.',
    exposure:'The paid path sees the peer label. The waived path does not. Neither can inspect again. Each later action reveals only its own label. Only the evaluator has the fixed potential outcomes.',
    expected:'Enumerate future actions on the fixed labels using independent uniform 48-bit draws. Accumulate exact integer path masses. Round reported results to 12 decimals.',
    realized:'Replay both paths with the recorded future draws. Check the entire paid path against the recorded tape.',
    forecast:'Model net forecast for reading versus losing the grant, conditional on the locked action and before either current label. waitValue is the model value of retaining the grant versus losing it.',
    units:'Future goals and work credits. Each extra goal adds 10 and saves 0.5 failure cost. Other shared costs cancel. Each paid read costs 0.4.',
    limits:'Selected reads and dependent synthetic rows. Sums describe local forks only. They do not decompose the full-policy effect or identify a population benefit. Later groups are excluded.',
    syntheticOnly:true,postHoc:true,independentRows:false,automaticPromotion:false};
  return {design,summary,entries};
}

// Counterexample to leaking unchosen outcomes or conditioning both branches
// on the paid trace. Change the last, unchosen label of a one-step win to
// match the observed label. All factual decisions and goals must survive.
// Both future actions now have equal value, leaving only the read fee.
function checkHiddenOutcome(tasks,sim,entries){
  const win=entries.find(x=>x.tick===2&&x.realizedNet>0);
  assert.ok(win);
  const b=win.panel-1,j=tasks.panels[b].findIndex(r=>r.id===win.id);
  const row={...tasks.panels[b][j]},run=sim.batches[b][j];
  const {paid,waived}=win.realized;
  assert.notEqual(paid.actions,waived.actions);
  const key='eval'+waived.actions.toUpperCase();
  const bits=[...row[key]];
  assert.equal(bits[win.window],'0');
  bits[win.window]='1';
  row[key]=bits.join('');
  const changed=replayRow(row,run,win.panel,win.mechanism);
  const original=entries.filter(x=>x.panel===win.panel&&x.id===win.id);
  assert.equal(changed.length,original.length);
  for(const [k,x] of changed.entries()){
    const y=original[k];
    assert.equal(x.window,y.window);
    assert.equal(round(x.forecastNet),y.forecastNet);
    assert.deepEqual(x.paid.realized,y.realized.paid);
    if(x.window===win.window){
      assert.equal(x.paid.weighted,denominator);
      assert.equal(x.waived.weighted,denominator);
      assert.equal(x.waived.realized.actions,waived.actions);
      assert.equal(x.waived.realized.goals,1);
    }else{
      assert.deepEqual(x.waived.realized,y.realized.waived);
      assert.equal(round(number(x.paid.weighted)),y.expectedGoals.paid);
      assert.equal(round(number(x.waived.weighted)),y.expectedGoals.waived);
    }
  }
}

export function checkForks({write=false}={}){
  const tasks=partitionPanels(),sim=load('simulation.json');
  const result=report(tasks,sim);
  checkHiddenOutcome(tasks,sim,result.entries);
  const first=result.entries[0];
  const b=first.panel-1,j=tasks.panels[b].findIndex(r=>r.id===first.id),i=first.window-1;
  const edits=[
    run=>run.training[0][3]='b',
    run=>run.scores.partition.tape[i][3]='-',
    run=>run.scores.partition.tape[i+1][4]=null,
    run=>run.scores.partition.tape[i+1][5]++,
    run=>run.scores.partition.tape[i+1][3]=first.read,
  ];
  for(const edit of edits){
    const changed=structuredClone(sim.batches[b][j]);
    edit(changed);
    assert.throws(()=>replayRow(tasks.panels[b][j],changed,first.panel,first.mechanism));
  }
  if(write)writeFileSync(new URL('forks.json',dir),JSON.stringify(result,null,2)+'\n');
  assert.deepEqual(load('forks.json'),result);
  return {status:'PASS',summary:result.summary,mutations:edits.length,hiddenOutcomeChecks:1};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);
  assert.ok(!args.length||args.length===1&&args[0]==='--write');
  console.log(JSON.stringify(checkForks({write:args.includes('--write')})));
}
