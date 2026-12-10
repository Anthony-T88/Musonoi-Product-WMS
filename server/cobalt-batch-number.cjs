'use strict';

function parts(value){
 if(typeof value!=='string')return null;
 const input=value.trim().toUpperCase();
 const modern=/^RMM?-CO-([0-9]{4})-([0-9]+)$/.exec(input);
 const legacy=modern?null:/^RMM?-CO-([0-9]+)-([0-9]{4})$/.exec(input);
 if(!modern&&!legacy)return null;
 const [year,serial]=modern?modern.slice(1):[legacy[2],legacy[1]];
 const number=serial.replace(/^0+/,'');
 return number?{year,number}:null;
}
function canonical(value){
 const batch=parts(value);
 return batch?'RMM-CO-'+batch.year+'-'+batch.number.padStart(3,'0'):null;
}
function aliasPattern(value){
 const batch=parts(value);
 return batch?'^RMM?-CO-('+batch.year+'-0*'+batch.number+'|(?![0-9]{4}-)0*'+batch.number+'-'+batch.year+')$':null;
}
module.exports={canonical,aliasPattern};
