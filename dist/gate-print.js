'use strict';
const gateSheet=document.querySelector('.sheet');
const gateArea=document.querySelector('.print-area');
const gatePrint=document.getElementById('gate-print');

function fitGatePermit(){
 const width=gateSheet.scrollWidth;
 const height=gateSheet.scrollHeight;
 if(!width||!height)return;
 // The browser viewport is unrelated to the selected physical form.
 const availableWidth=Number(gateArea.dataset.fitWidth)||gateArea.clientWidth-2;
 const availableHeight=Number(gateArea.dataset.fitHeight)||gateArea.clientHeight-2;
 const scale=Math.min(availableWidth/width,availableHeight/height);
 gateSheet.style.width=width+'px';
 gateSheet.style.setProperty('--gate-print-scale',String(scale));
 gateSheet.style.setProperty('--gate-sheet-width',width+'px');
}

window.addEventListener('beforeprint',fitGatePermit);
window.addEventListener('afterprint',fitGatePermit);
document.fonts.ready.then(()=>{
 fitGatePermit();
 gateSheet.dataset.fitReady='1';
 gatePrint.disabled=false;
});
gatePrint.addEventListener('click',()=>{
 fitGatePermit();
 window.print();
});
