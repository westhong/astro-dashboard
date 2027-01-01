"""極光頁：判讀規則（用 node 執行 static/aurora.js 的純函數）與接線檢查。"""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(not NODE, reason="node not installed")

PRELUDE = """
const L=require(%s),G=require(%s).mlat,A=require('assert');
const cm=a=>{const k=['ecmwf_ifs025','gem_seamless','icon_seamless','gfs_seamless'],o={};a.forEach((v,i)=>{if(v!==undefined)o[k[i]]={effective:v,usable:v!==null}});return o};
const T=['19:00','20:00','21:00','22:00','23:00','00:00','01:00','02:00','03:00','04:00','05:00','06:00','07:00'];
const loc=(id,f)=>({location_id:id,lat:51.18,lon:-115.57,darkness_window:{start:'19:50',end:'07:40'},hourly:T.map((t,i)=>({time:t,cloud_models:cm(f(i,t))}))});
const rep=ls=>({night_date:'2027-01-01',generated_at:'2027-01-01 09:31:00 CST',generated_utc:'2027-01-01T15:31:00+00:00',locations:ls});
const kp=f=>Array.from({length:16},(_,i)=>{const t=Date.UTC(2027,0,1)+i*108e5;return{time_tag:new Date(t).toISOString().slice(0,19),kp:f(t)}});
const NOON=Date.UTC(2027,0,1,18);
""" % (json.dumps((ROOT / "static/aurora.js").as_posix()), json.dumps((ROOT / "static/aurora-map.json").as_posix()))


def run(body):
    result = subprocess.run([NODE, "-e", PRELUDE + body], capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert result.returncode == 0, result.stderr[-1500:]


@needs_node
def test_oval_edge_and_bands():
    run("""
    A.equal(L.edgeForKp(0),66.5);A.equal(L.edgeForKp(9),48.1);A.equal(L.edgeForKp(12),48.1);
    A(Math.abs(L.edgeForKp(4.5)-57.3)<1e-9);A.equal(L.edgeForKp(null),null);A.equal(L.edgeForKp(NaN),null);
    A.deepEqual([-1,0,.1,4.5,4.6,9,9.1].map(L.band),[3,3,2,2,1,1,0]);A.equal(L.band(null),null);
    """)


@needs_node
def test_magnetic_latitude_grid():
    run("""
    A(Math.abs(L.mlat(G,51.18,-115.57)-57.54)<.15);A(Math.abs(L.mlat(G,62.45,-114.37)-68.51)<.15);
    A(Math.abs(L.mlat(G,60,179.9)-L.mlat(G,60,-179.9))<.2);A.equal(L.mlat(G,10,-115),null);
    """)


@needs_node
def test_cloud_thresholds_and_missing_values():
    run("""
    A.equal(L.cloudState([70,70,70,0]),'cloudy');A.equal(L.cloudState([69,70,70,0]),'split');
    A.equal(L.cloudState([30,30,30,100]),'clear');A.equal(L.cloudState([31,30,30,100]),'split');
    A.equal(L.cloudState([0,0,null,null]),'nodata');A.equal(L.cloudState([0,0,0,null]),'clear');
    A.deepEqual(L.clouds({cloud_models:cm([0,null,5])}),[0,null,5,null]);A.deepEqual(L.clouds({}),[null,null,null,null]);
    """)


@needs_node
def test_time_conversion_across_midnight():
    run("""
    const o=L.offset(rep([]));A.equal(o,-6*36e5);
    A.equal(L.hourMs('2027-01-01','19:00',o),Date.UTC(2027,0,2,1));A.equal(L.hourMs('2027-01-01','00:00',o),Date.UTC(2027,0,2,6));
    A.equal(L.offset({generated_at:'2027-01-01 08:31:00 MST',generated_utc:'2027-01-01T15:31:00+00:00'}),-7*36e5);A.equal(L.offset({}),null);
    const r=kp(t=>t===Date.UTC(2027,0,2,6)?4:1);A.equal(L.kpAt(r,Date.UTC(2027,0,2,6)),4);A.equal(L.kpAt(r,Date.UTC(2027,0,2,8,59)),4);A.equal(L.kpAt(r,Date.UTC(2027,0,2,9)),1);A.equal(L.kpAt(null,0),null);
    """)


@needs_node
def test_verdicts():
    run("""
    const V=(ls,f,n)=>L.verdict(rep(ls),f&&kp(f),G,n||NOON),bad=()=>[100,100,100,0],ok=()=>[0,0,0,90];
    A.equal(V([loc('a',bad)],()=>3.33).code,'cloudy');A.equal(V([loc('a',ok)],()=>0).band,1);
    A.equal(V([loc('a',ok)],()=>3.33).band,2);A.equal(V([loc('a',ok)],()=>6).band,3);
    A.equal(V([loc('a',ok)],null).code,'nokp');A.equal(V([loc('a',()=>[0])],()=>5).code,'nodata');
    A.equal(V([{location_id:'x',error:true}],()=>5).code,'nohours');A.equal(V([loc('a',ok)],()=>5,Date.UTC(2027,0,3)).code,'nohours');
    const far=rep([Object.assign(loc('s',ok),{lat:40})]);A.equal(L.verdict(far,kp(()=>1),G,NOON).code,'far');
    let b=V([loc('a',bad),loc('b',i=>i>=4&&i<=6?[0,0,0,0]:[100,100,100,100])],()=>5);
    A.equal(b.loc.location_id,'b');A.equal(b.from,'23:00');A.equal(b.to,'02:00');
    b=V([loc('a',(i)=>i===0?[0,0,0,0]:[100,100,100,100])],()=>5);A.equal(b.code,'cloudy');
    b=V([loc('a',()=>[100,100,0,60]),loc('b',()=>[40,40,0,60])],()=>5);A.equal(b.code,'split');A.equal(b.loc.location_id,'b');
    """)


@needs_node
def test_locations_with_different_start_hours_align_by_time():
    run("""
    const a=loc('a',()=>[100,100,100,100]),b=loc('b',(i,t)=>t==='22:00'?[1,2,3,4]:[90,90,90,90]);b.hourly=b.hourly.slice(1);a.hourly=a.hourly.slice(0,-1);
    const r=rep([b,a]),h=L.hours(r,L.offset(r));
    A.deepEqual(h.map(x=>x.t),T);A.deepEqual(L.cloudsAt(b,'22:00'),[1,2,3,4]);A.deepEqual(L.cloudsAt(b,'19:00'),[null,null,null,null]);
    const v=L.verdict(r,kp(()=>5),G,NOON);A.equal(v.from,'22:00');A.equal(v.to,'23:00');
    """)


@needs_node
def test_chances_and_live_sources():
    run("""
    A.deepEqual(L.chances(2,'cloudy'),['被雲阻擋','被雲阻擋']);A.deepEqual(L.chances(0,'cloudy'),['很低','很低']);A.deepEqual(L.chances(3,'clear'),['機會高','有機會']);A.deepEqual(L.chances(null),['資料不足','資料不足']);
    const rows=[{time_tag:'2027-01-01T10:00:00',active:true,bz_gsm:-3},{time_tag:'2027-01-01T10:05:00',active:false,bz_gsm:9},{time_tag:'2027-01-01T10:04:00',active:true,bz_gsm:null}];
    A.equal(L.latestActive(rows,'bz_gsm').bz_gsm,-3);A.equal(L.latestActive(null,'bz_gsm'),null);
    A.equal(L.stale('2027-01-01T10:00:00',Date.UTC(2027,0,1,10,19)),false);A.equal(L.stale('2027-01-01T10:00:00',Date.UTC(2027,0,1,10,21)),true);
    const at={lat:51.18,lon:-115.57},mk=s=>L.ovGrid({coordinates:[].concat(...Array.from({length:360},(_,o)=>Array.from({length:91},(_,a)=>[o,a,a>=s&&a<75?40:0])))});
    A.equal(L.nowState(mk(50),G,at).band,3);A.equal(L.nowState(mk(54),G,at).band,2);A.equal(L.nowState(mk(58),G,at).band,1);A.equal(L.nowState(mk(66),G,at).band,0);A.equal(L.nowState({},G,at).band,0);
    A(L.sunAlt(Date.UTC(2027,0,1,19,45),51.18,-115.57)>14);A(L.sunAlt(Date.UTC(2027,0,2,7,50),51.18,-115.57)<-60);
    """)


def test_page_wiring_and_published_copies():
    html = (ROOT / "static/index.html").read_text(encoding="utf-8")
    assert 'data-m="aurora"' in html and 'id="auroraview"' in html and "aurora.js?v=" in html
    build = (ROOT / "backend/build_report.py").read_text(encoding="utf-8")
    for name in ("aurora.js", "aurora-map.json"):
        assert name in build
        assert (ROOT / "docs" / name).read_bytes().replace(b"\r\n", b"\n") == (ROOT / "static" / name).read_bytes().replace(b"\r\n", b"\n")
