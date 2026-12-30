// Process selected pictures in memory. Never upload screenshots or raw OCR output.
function hint(anchors){
  const lines=anchors.flatMap(x=>String(x.text||'').split(/\n/)).map(x=>x.trim()).filter(Boolean);
  const texts=lines.join('\n');
  const date=texts.match(/20\d{2}[-年/.]\d{1,2}[-月/.]\d{1,2}/)?.[0]||'';
  const when=date?date.match(/\d+/g).map(x=>x.padStart(2,'0')).join('-')+' ':'';
  // Prefer the explicitly paid total. Never pick an arbitrary price from a cart.
  let amount='';
  for(const pattern of [/(?:实付|支付金额)[：:\s]*[¥￥]?\s*([\d,]+(?:\.\d{1,2})?)/g,
    /合计[：:\s]*[¥￥]?\s*([\d,]+(?:\.\d{1,2})?)/g,/[¥￥]\s*[-−]?\s*([\d,]+(?:\.\d{1,2})?)/g,
    /(?:^|\n)[-−]\s*(\d+\.\d{2})(?=\n|$)/g]){
    let m;
    while((m=pattern.exec(texts))){
      const current=m[1].replace(/,/g,'');
      if(amount&&Number(current)!==Number(amount))return '';
      amount=current;
    }
    if(amount)break;
  }
  const business=lines.find(x=>x.length>=2&&x.length<=26&&!/[\d￥¥]|时间|成功|交易|详情|账单|支付|单号|退款|合计|实付|收款|付款|方式|银行|微信|支付宝/.test(x));
  if(!amount||!business||/退款|已关闭|未付款|转账|支付失败|待支付|收款成功/.test(texts))return '';
  return when+business+' '+amount.replace(/,/g,'')+'元';
}
async function read(path){
  if(!wx.createVKSession||!wx.createOffscreenCanvas)throw Error('当前设备无法读图，请改用文字。');
  const canvas=wx.createOffscreenCanvas({type:'2d',width:1,height:1});
  const img=canvas.createImage();
  await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=reject;img.src=path});
  const scale=Math.min(1,1800/Math.max(img.width,img.height));
  const width=canvas.width=Math.max(1,Math.round(img.width*scale));
  const height=canvas.height=Math.max(1,Math.round(img.height*scale));
  const ctx=canvas.getContext('2d');
  ctx.drawImage(img,0,0,width,height);
  const frameBuffer=ctx.getImageData(0,0,width,height).data.buffer;
  const gl=wx.createOffscreenCanvas({type:'webgl',width:16,height:16}).getContext('webgl');
  const session=wx.createVKSession({track:{OCR:{mode:2}},version:'v1',gl});
  let timer,closed=false;
  try{
    return await new Promise((resolve,reject)=>{
      const fail=()=>reject(Error('本机图片识别未完成，请尝试输入文字。'));
      timer=setTimeout(fail,12000);
      session.on('updateAnchors',anchors=>{
        try{resolve(hint(anchors))}catch{fail()}
      });
      session.start(err=>{
        if(closed)return;
        if(err)return fail();
        try{session.runOCR({frameBuffer,width,height})}catch{fail()}
      });
    });
  }finally{
    closed=true;clearTimeout(timer);
    try{session.stop?.()}finally{session.destroy?.()}
  }
}
module.exports={hint,read};
