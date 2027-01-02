const {CashPlan}=require('../lib/engine');
const {periods,recentRange,rangeQuery}=require('../lib/bill-dates');

function initialDates(month,range,today) {
  const base=range?.start?range:recentRange(today,month&&month<=today.slice(0,7)?month:today.slice(0,7));
  return {today,draftStart:base.start,draftEnd:base.end,rangeError:''};
}
const actions={
  openDates(){
    if(this.data.scope||this.data.busy||this.data.batch)return;
    const {month,dateRange}=this.data;
    this.setData({...initialDates(month,dateRange,CashPlan.today()),datePickerOpen:true});
    this.syncBackGuard?.();
  },
  exportDates(){
    if(!this.data.dateRange||this.data.busy)return;
    wx.navigateTo({url:'/statements/export?month='+this.data.month+rangeQuery(this.data.dateRange)});
  },
  closeDates(){this.setData({datePickerOpen:false,rangeError:''});this.syncBackGuard?.();},
  editDate(e){
    const {field}=e.currentTarget.dataset;
    if(['draftStart','draftEnd'].includes(field))this.setData({[field]:e.detail.value,rangeError:''});
  },
  applyDates(){
    const {draftStart:start,draftEnd:end}=this.data;
    let range;
    try{ range=recentRange(CashPlan.today(),'',{key:'custom',start,end}); }
    catch(e){ return this.setData({rangeError:e.message}); }
    this.changeDates(range);
  },
  quickDates(e){
    const {key}=e.currentTarget.dataset;
    if(periods.some(p=>p.key===key&&p.days))
      this.changeDates(recentRange(CashPlan.today(),'',{key}));
  },
  toggleAllMonths(){
    this.changeDates(this.data.dateRange?.key==='all'?null:{key:'all'});
  },
  resetDates(){this.changeDates(null)},
  changeDates(dateRange){
    if(this.data.scope||this.data.busy||this.data.batch)return;
    this.tab='';this.checkLimit=24;
    this.setData({dateRange,annual:false,limit:60,rangeError:'',datePickerOpen:false,
      openedDue:'',status:'',refundsOnly:false});
    this.syncBackGuard?.();
    this.render();
  },
};
module.exports={actions,initialDates};
