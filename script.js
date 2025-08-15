/********** UTIL **********/
const $ = (id) => document.getElementById(id);
const fmt = (n) => (isFinite(n) ? (+n).toFixed(3) : "0.000");
const nowStr = () => {
  const d = new Date(), p = (x)=>String(x).padStart(2,"0");
  return `${p(d.getDate())}/${p(d.getMonth()+1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2);
const escapeHtml = (s)=>String(s).replace(/[&<>"']/g, c=>({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

/********** STATE **********/
let port, reader, keepReading=false, currentLive={val:null, unit:'kg'};
let lotCursor=1, lotIndex=1, rows=[]; loadState();
// auto-save guards
let lastSavedVal=null, lastSaveAt=0;
const SAVE_COOLDOWN=1500;   // ms
const MIN_DELTA=0.005;      // 5g

/********** SERIAL **********/
const log = (m)=>{ $("log").textContent += m+"\n"; $("log").scrollTop = $("log").scrollHeight; };
const setStatus = (s)=> $("status").textContent = s;

function parseWeightLine(line){
  // Ví dụ: "  12.345 kg" | "ST,GS,  1234.5g"
  const unitMatch = line.match(/\b(mg|g|kg|lb|pcs|%)\b/i);
  const unit = unitMatch ? unitMatch[1].toLowerCase() : 'g';
  const num  = line.replace(',', '.').match(/[-+]?\d+(\.\d+)?/);
  if(!num) return null;
  let val = parseFloat(num[0]);
  if(unit==='g') val/=1000;
  if(unit==='mg') val/=1e6;
  if(unit==='lb') val*=0.45359237;
  return {val, unit:'kg'};
}

async function readLoop(){
  const dec = new TextDecoderStream();
  const closed = port.readable.pipeTo(dec.writable);
  const lines = dec.readable.pipeThrough(new TransformStream({
    start(c){ this.buf=""; }, transform(chunk,c){
      this.buf += chunk;
      const parts = this.buf.split(/\r?\n/); this.buf = parts.pop();
      parts.forEach(p=>c.enqueue(p));
    }
  }));
  reader = lines.getReader();
  keepReading = true;
  setStatus("Đang đọc dữ liệu…"); log("Bắt đầu đọc…");

  try{
    while(keepReading){
      const {value, done} = await reader.read(); if(done) break;
      if(!value) continue;
      log("RX: "+value);
      const parsed = parseWeightLine(value.trim());
      if(parsed){
        currentLive = parsed;
        $("liveWeight").textContent = fmt(parsed.val);
        $("liveUnit").textContent   = parsed.unit;
        autoCalc();
        tryAutoSave(parsed.val); // <<< tự trừ bì & lưu
      }
    }
  }catch(e){ log("Lỗi đọc: "+e.message); }
  finally{ reader?.releaseLock(); }
}

/********** CONNECT UI **********/
$("connect").addEventListener("click", async ()=>{
  try{
    if(!("serial" in navigator)){ alert("Dùng Chrome/Edge và mở qua http://localhost."); return; }
    const opt = {
      baudRate:+$("baud").value, dataBits:+$("dataBits").value,
      parity:$("parity").value, stopBits:+$("stopBits").value, flowControl:'none'
    };
    port = await navigator.serial.requestPort();
    await port.open(opt);
    $("connect").disabled = true; $("disconnect").disabled = false;
    setStatus(`Kết nối: baud=${opt.baudRate}, ${opt.dataBits}${opt.parity[0].toUpperCase()}${opt.stopBits}`);
    await readLoop();
  }catch(e){
    if(String(e).includes("No port selected")){ setStatus("Chưa chọn cổng."); log("Đóng hộp chọn cổng."); }
    else{ setStatus("Lỗi kết nối."); log("Không thể mở cổng: "+e.message); }
  }
});
$("disconnect").addEventListener("click", async ()=>{
  try{ keepReading=false; await reader?.cancel(); await port?.close(); }catch{}
  $("connect").disabled=false; $("disconnect").disabled=true; setStatus("Đã ngắt kết nối"); log("Ngắt kết nối.");
});

/********** CAPTURE MANUAL **********/
$("capGross").addEventListener("click", ()=>{ if(currentLive.val==null) return alert("Chưa có dữ liệu."); $("gross").value=fmt(currentLive.val); autoCalc(); });
$("capTare").addEventListener("click", ()=>{ if(currentLive.val==null) return alert("Chưa có dữ liệu."); $("tare").value=fmt(currentLive.val); autoCalc(); });

/********** FORM CALC **********/
["gross","tare"].forEach(id => $(id).addEventListener("input", autoCalc));
function autoCalc(){
  const g = parseFloat($("gross").value)||0, t = parseFloat($("tare").value)||0;
  $("net").value = fmt(Math.max(g-t,0));
}

/********** AUTO SAVE WHEN DATA ARRIVES **********/
function tryAutoSave(grossKg){
  if(!$("autoSaveOnData").checked) return;
  const product = $("product").value.trim();
  const tare = parseFloat($("tare").value)||0;
  if(!product || !(grossKg>0)) return;
  const net = grossKg - tare; if(!(net>0)) return;

  const now = Date.now();
  if(lastSavedVal!==null && Math.abs(grossKg-lastSavedVal)<MIN_DELTA) return;
  if(now-lastSaveAt<SAVE_COOLDOWN) return;

  $("gross").value = fmt(grossKg); $("net").value = fmt(net);
  handleSave($("autoPrintOnSave").checked);
  lastSavedVal = grossKg; lastSaveAt = now;
}

/********** SAVE / PRINT / FINALIZE **********/
$("saveOnly").addEventListener("click", ()=>handleSave(false));
$("savePrint").addEventListener("click", ()=>handleSave(true));
$("finalize").addEventListener("click", finalizeLot);

function validateForm(){
  const product = $("product").value.trim();
  const gross = +($("gross").value||0);
  const net   = +($("net").value||0);
  if(!product) return alert("Nhập TÊN SẢN PHẨM"), false;
  if(!(gross>0)) return alert("Gross phải > 0"), false;
  if(!(net>0)) return alert("Net phải > 0"), false;
  return true;
}

function handleSave(shouldPrint){
  if(!validateForm()) return;
  const row = {
    id: uuid(),
    ts: new Date().toISOString(),
    timeText: nowStr(),
    product: $("product").value.trim(),
    gross: +$("gross").value,
    tare:  +$("tare").value || 0,
    net:   +$("net").value,
    note:  $("note").value.trim(),
    lot: lotIndex,
    lotSeq: lotCursor
  };
  rows.push(row); lotCursor++; saveState(); renderTable(); renderSumTable();
  if(shouldPrint) printLabel(row);

  const target = +$("lotTarget").value || 6;
  if($("autoFinalize").checked && (lotCursor-1) >= target) finalizeLot();

  $("gross").value=""; $("net").value=""; // giữ lại tare & tên SP cho lượt sau
}

function finalizeLot(){
  const target = +$("lotTarget").value || 6;
  const lotRows = rows.filter(r=>r.lot===lotIndex);
  const lotNet = lotRows.reduce((s,r)=>s+r.net,0);
  alert(`TỔNG KẾT LÔ #${lotIndex}\nSố lần: ${lotRows.length}/${target}\nTổng NET: ${fmt(lotNet)} kg`);
  lotIndex++; lotCursor=1; saveState(); renderTable(); renderSumTable();
}

/********** TABLE **********/
$("search").addEventListener("input", renderTable);
function renderTable(){
  const tb = $("tbl").querySelector("tbody"); tb.innerHTML="";
  const q = $("search").value.trim().toLowerCase();
  let sumG=0,sumT=0,sumN=0, idx=1;
  for(const r of rows){
    const text=(r.product+" "+(r.note||"")).toLowerCase();
    if(q && !text.includes(q)) continue;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${idx++}</td>
      <td>${r.timeText}</td>
      <td>${escapeHtml(r.product)}</td>
      <td>${fmt(r.gross)}</td>
      <td>${fmt(r.tare)}</td>
      <td><b>${fmt(r.net)}</b></td>
      <td>${r.lot}.${r.lotSeq}</td>
      <td>${escapeHtml(r.note||"")}</td>
      <td>
        <button class="btn" data-act="print" data-id="${r.id}">In</button>
        <button class="btn" data-act="edit"  data-id="${r.id}">Sửa</button>
        <button class="btn danger" data-act="del" data-id="${r.id}">Xoá</button>
      </td>`;
    tb.appendChild(tr);
    sumG+=r.gross; sumT+=r.tare; sumN+=r.net;
  }
  $("sumGross").textContent=fmt(sumG);
  $("sumTare").textContent =fmt(sumT);
  $("sumNet").textContent  =fmt(sumN);

  tb.querySelectorAll("button").forEach(b=>{
    const id=b.dataset.id;
    b.addEventListener("click", ()=>{
      if(b.dataset.act==="del"){
        if(confirm("Xoá dòng này?")){ rows=rows.filter(x=>x.id!==id); saveState(); renderTable(); renderSumTable(); }
      }else if(b.dataset.act==="print"){
        printLabel(rows.find(x=>x.id===id));
      }else if(b.dataset.act==="edit"){
        openEdit(id);
      }
    });
  });
}

function openEdit(id){
  const r = rows.find(x=>x.id===id); if(!r) return;
  $("editId").value=r.id; $("editProduct").value=r.product;
  $("editGross").value=fmt(r.gross); $("editTare").value=fmt(r.tare);
  $("editNet").value=fmt(r.net); $("editNote").value=r.note||"";
  const recalc=()=>{ const g=+$("editGross").value||0, t=+$("editTare").value||0; $("editNet").value=fmt(Math.max(g-t,0)); };
  $("editGross").oninput=recalc; $("editTare").oninput=recalc;
  $("btnSaveEdit").onclick=()=>{
    r.product=$("editProduct").value.trim();
    r.gross=+$("editGross").value; r.tare=+$("editTare").value; r.net=+$("editNet").value;
    r.note=$("editNote").value.trim(); saveState(); renderTable(); renderSumTable();
  };
  $("editDlg").showModal();
}

/********** PRINT LABEL (no copyright) **********/
function printLabel(r){
  if(!r) return;
  const el = $("printArea");
  el.innerHTML = `
    <div class="label">
      <div class="top">
        <img src="logo.png" alt="logo" />
        <div>
          <h3>PHIẾU CÂN – Lần ${r.lot}.${r.lotSeq}</h3>
          <div class="muted">VIET HAN – AN TÂM · AN TOÀN · AN PHÁT</div>
        </div>
      </div>
      <div class="row"><div class="muted">Ngày giờ</div><div>${r.timeText}</div></div>
      <div class="row"><div class="muted">Sản phẩm</div><div><b>${escapeHtml(r.product)}</b></div></div>
      <hr/>
      <div class="row"><div>GROSS</div><div class="big">${fmt(r.gross)} kg</div></div>
      <div class="row"><div>TARE</div><div class="big">${fmt(r.tare)} kg</div></div>
      <div class="row"><div>NET</div><div class="big">${fmt(r.net)} kg</div></div>
      ${r.note ? `<div class="row"><div class="muted">Ghi chú</div><div>${escapeHtml(r.note)}</div></div>` : ""}
      <hr/>
      <div class="row"><div class="muted">Lô</div><div>#${r.lot}.${r.lotSeq}</div></div>
    </div>`;
  el.style.display="block"; window.print(); setTimeout(()=>{ el.style.display="none"; }, 300);
}

/********** SUMMARY BY PRODUCT **********/
function renderSumTable(){
  const map=new Map();
  for(const r of rows){
    const key=r.product.trim();
    const rec=map.get(key)||{count:0,net:0};
    rec.count++; rec.net+=r.net; map.set(key,rec);
  }
  const tb=$("tblSum").querySelector("tbody"); tb.innerHTML="";
  for(const [name,rec] of map){
    const tr=document.createElement("tr");
    tr.innerHTML=`<td>${escapeHtml(name)}</td><td>${rec.count}</td><td>${fmt(rec.net)}</td>`;
    tb.appendChild(tr);
  }
}

/********** EXPORT / CLEAR **********/
$("exportAll").addEventListener("click", ()=>exportData(false));
$("exportSum").addEventListener("click", ()=>exportData(true));
$("clearAll").addEventListener("click", ()=>{
  if(confirm("Xoá toàn bộ dữ liệu?")){ rows=[]; lotCursor=1; lotIndex=1; saveState(); renderTable(); renderSumTable(); }
});
function exportData(isSummary){
  const name = isSummary ? "TongHopSanPham.xlsx" : "DanhSachCan.xlsx";
  if(typeof XLSX!=="undefined"){
    let ws;
    if(!isSummary){
      const data=[["#","Thời gian","Tên sản phẩm","Gross (kg)","Tare (kg)","Net (kg)","Lô","Ghi chú"]];
      rows.forEach((r,i)=>data.push([i+1,r.timeText,r.product,+fmt(r.gross),+fmt(r.tare),+fmt(r.net),`${r.lot}.${r.lotSeq}`,r.note||""]));
      ws=XLSX.utils.aoa_to_sheet(data);
    }else{
      const map=new Map();
      rows.forEach(r=>{
        const k=r.product.trim(); const rec=map.get(k)||{count:0,net:0}; rec.count++; rec.net+=r.net; map.set(k,rec);
      });
      const data=[["Tên sản phẩm","Số dòng","Tổng NET (kg)"]];
      map.forEach((v,k)=>data.push([k,v.count,+fmt(v.net)]));
      ws=XLSX.utils.aoa_to_sheet(data);
    }
    const wb=XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb,ws,isSummary?"TongHop":"ChiTiet"); XLSX.writeFile(wb,name);
  }else{
    alert("Không tải được thư viện XLSX – sẽ xuất CSV.");
    let csv=""; if(!isSummary){
      csv+="#,Thời gian,Tên sản phẩm,Gross (kg),Tare (kg),Net (kg),Lô,Ghi chú\n";
      rows.forEach((r,i)=>csv+=`${i+1},${r.timeText},"${r.product}",${fmt(r.gross)},${fmt(r.tare)},${fmt(r.net)},${r.lot}.${r.lotSeq},"${r.note||""}"\n`);
      downloadFile("DanhSachCan.csv",csv);
    }else{
      const map=new Map(); rows.forEach(r=>{const k=r.product.trim(); const rec=map.get(k)||{count:0,net:0}; rec.count++; rec.net+=r.net; map.set(k,rec);});
      csv+="Tên sản phẩm,Số dòng,Tổng NET (kg)\n"; map.forEach((v,k)=>csv+=`"${k}",${v.count},${fmt(v.net)}\n`);
      downloadFile("TongHopSanPham.csv",csv);
    }
  }
}
function downloadFile(name,content){
  const blob=new Blob([content],{type:"text/csv;charset=utf-8"});
  const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=name; a.click(); URL.revokeObjectURL(a.href);
}

/********** PERSIST **********/
function saveState(){ localStorage.setItem("scaleAppState", JSON.stringify({rows,lotCursor,lotIndex})); }
function loadState(){ try{ const s=JSON.parse(localStorage.getItem("scaleAppState")||"null"); if(s){ rows=s.rows||[]; lotCursor=s.lotCursor||1; lotIndex=s.lotIndex||1; } }catch{} }
renderTable(); renderSumTable();
