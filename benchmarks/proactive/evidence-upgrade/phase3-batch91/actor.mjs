import {planInformationReview} from '../../../../src/runtime/review-information-value.ts';

// This process receives public versions and the projected, paid evidence view only.
process.on('message',m=>{
  try{
    if(m.stage==='close') {
      const cpu=process.cpuUsage();
      process.send({cpuMs:(cpu.user+cpu.system)/1000});
      return;
    }
    const t=performance.now();
    const plan=planInformationReview(m.window,m.history,m.arm,m.price);
    process.send({plan,reasoningMs:performance.now()-t});
  }catch(e){process.send({error:String(e.stack??e)});}
});
