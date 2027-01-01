const swipe = require('../../lib/swipe');
Component({
  properties:{
    primary:String,
    destructive:String,
    disabled:Boolean,
    label:String,
  },
  data:{opened:false,offset:0,dragging:false},
  observers:{
    'disabled,primary,destructive'(){ if (this.data.opened || this.gesture) this.close(); }
  },
  lifetimes:{
    detached(){swipe.release(this);}
  },
  pageLifetimes:{hide(){this.close();}},
  methods:{
    width(){
      const {primary,destructive} = this.data;
      return (primary ? (primary.length>3 ? 208 : 128) : 0) + (destructive ? 128 : 0);
    },
    settle(opened){
      this.gesture=null;
      if(opened)swipe.claim(this);
      else swipe.release(this);
      this.setData({opened,dragging:false,offset:opened?this.width():0});
    },
    close(){
      if(this.data.opened||this.gesture||this.data.offset)this.settle(false);
    },
    start(e){
      this.ignoreTap=false;
      if(this.data.disabled||e.touches.length!==1)return this.close();
      const open=this.data.opened;
      if(!open)this.ignoreTap=swipe.closeSwipe();
      const {clientX,clientY}=e.touches[0];
      this.gesture={x:clientX,y:clientY,open,scale:750/(wx.getWindowInfo?.().windowWidth||375)};
    },
    move(e){
      const g=this.gesture;
      if(!g)return;
      if(e.touches.length!==1)return this.cancel();
      const dx=g.x-e.touches[0].clientX,dy=g.y-e.touches[0].clientY;
      if(!g.horizontal){
        if(Math.max(Math.abs(dx),Math.abs(dy))<7)return;
        this.ignoreTap=true;
        // Never capture vertical scrolling or a diagonal pull-to-refresh.
        if(Math.abs(dx)<Math.abs(dy)*1.3||!this.width())return this.close();
        g.horizontal=true;
      }
      const width=this.width();
      g.delta=dx*g.scale;
      const offset=Math.round(Math.max(0,Math.min(width,(g.open?width:0)+g.delta)));
      if(this.data.offset!==offset)this.setData({offset,dragging:true});
    },
    end(e){
      // Some devices only send the final coordinates for a fast flick.
      if(e?.changedTouches?.length===1)this.move({touches:e.changedTouches});
      const g=this.gesture;
      if(!g)return;
      if(!g.horizontal){this.gesture=null;return;}
      const threshold=Math.min(78,this.width()*.4);
      this.settle(g.open?g.delta>-threshold:g.delta>=threshold);
    },
    cancel(){
      this.ignoreTap=true;
      if(this.gesture)this.settle(this.gesture.open);
    },
    hold(){
      if(this.data.disabled||!this.width()||this.gesture?.horizontal)return;
      this.ignoreTap=true;
      this.settle(true);
    },
    activate(){
      if(this.ignoreTap||this.data.disabled)return;
      if(this.data.opened)return this.close();
      this.triggerEvent('activate');
    },
    action(e){
      if(this.data.disabled||!this.data.opened)return;
      this.close();
      this.triggerEvent(e.currentTarget.dataset.event);
    }
  }
});
