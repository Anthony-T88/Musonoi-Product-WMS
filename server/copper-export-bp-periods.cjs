'use strict';

// Dates in the original BP Tracking sheet, including its recorded observed holidays.
const holidays=[
 ['元旦 / New Year’s Day','2025-01-01','2026-01-01'],
 ['烈士纪念日 / Day of the Martyrs','2025-01-04','2026-01-04'],
 ['英雄纪念日 / Heroes’ Day','2025-01-16','2026-01-16'],
 ['英雄纪念日 / Heroes’ Day','2025-01-17','2026-01-19'],
 ['金班古纪念日 / Kimbangu Day','2025-04-06','2026-04-06'],
 ['劳动节 / Labour Day','2025-05-01','2026-05-01'],
 ['解放日 / Liberation Day','2025-05-17','2026-05-17'],
 ['独立日 / Independence Day','2025-06-30','2026-06-30'],
 ['父母节 / Parents’ Day','2025-08-01','2026-08-01'],
 ['圣诞节 / Christmas Day','2025-12-25','2026-12-25']
];
const days=holidays.flatMap(([name,...dates])=>dates.map(date=>({name,date}))).sort((a,b)=>a.date.localeCompare(b.date));
const holidayDates=new Set(days.map(day=>day.date));
const firstYear=days[0].date.slice(0,4),lastYear=days.at(-1).date.slice(0,4);
const dayMs=86400000,rate=250;
const instant=date=>Date.parse(date+'T00:00:00Z');

// Ordinance 23/042 lists recurring public holidays. A Sunday observance moves
// to Saturday under Article 2, already excluded by the Monday–Friday calendar.
// Add separately announced working-day observances by date as notices are verified.
const recurringHolidays=new Set(holidays.map(([,date])=>date.slice(5)));
const observedHolidays=new Set([
 '2025-01-03','2025-04-04','2025-05-16',
 '2026-01-05','2026-01-19','2026-05-18','2026-08-03'
]);

function workingDays(start,end,isHoliday){
 let count=0;
 for(let time=instant(start);time<=instant(end);time+=dayMs){
  const date=new Date(time),weekday=date.getUTCDay();
  if(weekday>0&&weekday<6&&!isHoliday(date.toISOString().slice(0,10)))count++;
 }
 return count;
}

function workspaceTiming(lots,today){
 if(!lots.length||lots.some(row=>!row.loaded_on||row.loaded_on>today))return null;
 const start=lots.map(row=>row.loaded_on).sort()[0];
 const finished=lots.every(row=>row.dates.ready>=row.loaded_on&&row.dates.ready<=today);
 const end=finished?lots.map(row=>row.dates.ready).sort().at(-1):today;
 return {start,end,finished,calendar_days:(instant(end)-instant(start))/dayMs+1,
  working_days:workingDays(start,end,date=>recurringHolidays.has(date.slice(5))||observedHolidays.has(date))};
}

function calculate(row,today){
 const end=row.ready||today;
 const buyerPeriod=row.loadDate&&row.loadDate<=end?(instant(end)-instant(row.loadDate))/dayMs+1:null;
 let agencyPeriod=null;
 if(row.labDate&&row.ready&&row.labDate<=row.ready&&row.labDate.slice(0,4)>=firstYear&&row.ready.slice(0,4)<=lastYear){
  agencyPeriod=workingDays(row.labDate,row.ready,date=>holidayDates.has(date));
 }
 const fee=(period,grace)=>period==null||row.trips==null?null:Math.max(0,period-grace)*rate*row.trips;
 return {buyerPeriod,agencyPeriod,demurrage:fee(buyerPeriod,12),agencyDemurrage:fee(agencyPeriod,6)};
}

function write(sheet,columns,rows,today,pending){
 const column=key=>columns.findIndex(col=>col.key===key)+1;
 const holidayHeader=rows.length+5;
 const holidayRow=(index,label,value)=>{
  sheet.mergeCells(index,1,index,3);
  const row=sheet.getRow(index);
  row.getCell(1).value=label;
  row.getCell(4).value=value;
  return row;
 };
 holidayRow(holidayHeader,'节假日 / Holidays','日期 / Date').font={bold:true};
 for(const [index,{name,date}] of days.entries()){
  holidayRow(holidayHeader+1+index,name,new Date(instant(date))).getCell(4).numFmt='dd/mm/yyyy';
 }
 const note=holidayHeader+days.length+1;
 sheet.mergeCells(note,1,note,8);
 sheet.getCell(note,1).value='原台账节假日仅覆盖 2025–2026 年 / Original holiday calendar covers 2025–2026 only';
 const calendar='$D$'+(holidayHeader+1)+':$D$'+(holidayHeader+days.length);
 const blank='"'+pending.replaceAll('"','""')+'"';
 for(const [i,item] of rows.entries()){
  const row=sheet.getRow(i+3),cell=key=>row.getCell(column(key));
  const ready=cell('ready').address,load=cell('loadDate').address,lab=cell('labDate').address;
  const buyer=cell('buyerPeriod').address,agency=cell('agencyPeriod').address,trips=cell('trips').address;
  const end='IF(ISNUMBER('+ready+'),'+ready+',TODAY())';
  const values=calculate(item,today);
  const formula=(key,text)=>{cell(key).value={formula:text,result:values[key]??pending};};
  formula('buyerPeriod','IF(AND(ISNUMBER('+load+'),'+load+'<='+end+'),INT('+end+'-'+load+'+1),'+blank+')');
  formula('agencyPeriod','IF(COUNT('+lab+','+ready+')=2,IF(AND('+lab+'<='+ready+',YEAR('+lab+')>=YEAR(MIN('+calendar+')),YEAR('+ready+')<=YEAR(MAX('+calendar+'))),NETWORKDAYS('+lab+','+ready+','+calendar+'),'+blank+'),'+blank+')');
  formula('demurrage','IF(COUNT('+buyer+','+trips+')=2,MAX(0,'+buyer+'-12)*'+rate+'*'+trips+','+blank+')');
  formula('agencyDemurrage','IF(COUNT('+agency+','+trips+')=2,MAX(0,'+agency+'-6)*'+rate+'*'+trips+','+blank+')');
 }
}

module.exports={calculate,write,workspaceTiming};
