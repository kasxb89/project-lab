const taskStatuses=new Set(['queued','running','succeeded','failed','cancelled']);
const registrationStatuses=new Set(['registering','processing','ready','failed','submission_unknown']);
const billingFields=['id','reservationId','taskId','status','tool','modelId','quotedCredits','reservedCredits','actualCredits','reason'];
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const financialSignature=billing=>object(billing)?JSON.stringify(billingFields.filter(key=>billing[key]!==undefined).map(key=>[key,billing[key]])):null;

/** The page owner never changes. Remember every observed task for the page's
 * lifetime: evicting entries from a large history would retrigger each poll.
 * Cache before emitting, so an event listener can safely read the tasks again.
 */
export function createTaskBalanceObserver(emit) {
  const seen=new Map();
  return (value,namespace='')=>{
    const items=Array.isArray(value)?value:[value];
    const observations=[];
    for(const item of items){
      if(!object(item))continue;
      observations.push(item);
      // Agent views intentionally contain only a public task summary.
      for(const run of Array.isArray(item.runs)?item.runs:[]){
        if(!object(run))continue;
        observations.push(run.planner);
        for(const step of Array.isArray(run.steps)?run.steps:[])if(object(step))observations.push(step.task);
      }
    }
    let changed=false;
    for(const item of observations){
      if(!object(item)||typeof item.id!=='string'||!item.id)continue;
      const family=typeof item.tool==='string'&&Array.isArray(item.outputs)&&taskStatuses.has(item.status)?'task':typeof item.roleId==='string'&&typeof item.clientRequestId==='string'&&registrationStatuses.has(item.status)?'registration':null;
      if(!family)continue;
      const key=JSON.stringify([namespace,family,item.id]),previous=seen.get(key);
      const timestamp=typeof item.updatedAt==='string'?Date.parse(item.updatedAt):NaN;
      if(previous&&Number.isFinite(timestamp)&&Number.isFinite(previous.timestamp)&&timestamp<previous.timestamp)continue;
      // Missing billing in an Agent summary means "not included", not refunded.
      const billing=Object.hasOwn(item,'billing')?financialSignature(item.billing):previous?.billing;
      const signature=JSON.stringify([item.status,billing]);
      if(!previous||signature!==previous.signature)changed=true;
      seen.set(key,{signature,billing,timestamp:Number.isFinite(timestamp)?timestamp:previous?.timestamp});
    }
    if(changed)emit();
    return changed;
  };
}
