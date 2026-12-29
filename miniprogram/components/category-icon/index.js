const {initial}=require('../../lib/icons');
const {tones}=require('../../lib/accents');
Component({
  properties:{
    value:{type:String,observer(value) {
      if (value?.startsWith('text:')) {
        const end=value.indexOf(':',5);
        const {ink,base}=tones[value.slice(5,end)] || tones.slate;
        this.setData({glyph:value.slice(end+1),ink,base});
      } else if (this.data.glyph) this.setData({glyph:''});
    }},
    label:String,
  },
  data:{glyph:'',ink:'',base:''},
  imageError(e) {
    // Ignore late errors when the cell has already been recycled.
    if (e.currentTarget.dataset.src===this.data.value)
      this.setData({glyph:initial(this.data.label),ink:tones.blue.ink,base:tones.blue.base});
  },
});
