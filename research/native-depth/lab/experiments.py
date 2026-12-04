from pathlib import Path
import subprocess,shutil,json,re,sys,concurrent.futures,os
lab_path=Path(os.environ['TON_GAS_LAB']).resolve()
root=lab_path / 'hypotheses'
root.mkdir(parents=True, exist_ok=True)
def run(cfg):
 w,h,name,flags=cfg
 src=(lab_path / 'radix')/f'w{w}-h{h}'
 p=root/f'w{w}-h{h}-{name}';p.mkdir(exist_ok=True)
 shutil.copytree(src/'contracts',p/'contracts',dirs_exist_ok=True)
 for f in ('Acton.toml','vectors.js','gas-config.js','cache-size.js','cache-trace.js','config-109640925.boc','run.js'):shutil.copy(src/f,p/f)
 if not (p/'node_modules').exists():(p/'node_modules').symlink_to(src/'node_modules')
 sp=p/'contracts/cache-signature.tolk'; s=sp.read_text()
 cp=p/'contracts/Cached256.tolk'; c=cp.read_text()
 if 'prefix' in flags:
  c=c.replace('fun verifiedTree(', '@pure fun prefix(header: slice, full: slice): bool asm "SDPFX"\n\nfun verifiedTree(').replace('s.loadBits(264).bitsEqual(header as slice)','prefix(header as slice,s)')
 if 'sdcheck' in flags:
  a=s.index('    assert (depths.loadUint');s=s[:a]+('''    val expected = beginCell().storeUint(top,7).storeUint(low,252).storeUint(16383-sum,14).toSlice();
    assert (expected.bitsEqual(depths)) throw 108;
}
''' if w==128 else '''    val expected = beginCell().storeUint(low,256).storeUint(65535-sum,16).toSlice();
    assert (expected.bitsEqual(depths)) throw 108;
}
''')
 if 'short' in flags: s=s.replace('102 THROWIF','63 THROWIF')
 pat=r'(\d+) PUSHINT\n    REPEAT:<\{\n(.*?)    \}>'
 m=re.search(pat,s,re.S); n=int(m[1]);body=m[2]
 if 'ld' in flags:
  body='        XCTOS 102 THROWIF\n'+(f'        LDREF ROTREV CDEPTH {w.bit_length()-1} STUR SWAP\n')*3+'        0 PLDREFIDX\n'
 if 'unroll' in flags or 'ld' in flags:
  batch=int(next((x[1:] for x in flags if re.fullmatch(r'b\d+',x)),'2')) if 'unroll' in flags else 1
  rep=n//batch
  code=(f'{rep} PUSHINT\n    REPEAT:<{{\n'+body*batch+'    }>\n' if rep>1 else body*batch)+body*(n%batch)
  s=s[:m.start()]+code.rstrip()+s[m.end():]
 if 'split' in flags:
  c=c.replace('st.skipBits(264 * advance);\n    val selected = st.loadBits(264);','val selA = st.loadBits(264);\n    val selB = st.loadBits(264);\n    val selected = advance != 0 ? selB : selA;')
 if 'pad' in flags:
  s=s.replace('var depths = depthBytes(group);', 'var depths = depthBytes(group);\n    assert (depths.loadUint(3) == 7) throw 108;\n    assert (depths.loadUint(256) == (digest ^ 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff)) throw 108;')
  s=s.replace('    assert (depths.loadUint(7) == top) throw 108;\n','').replace('    assert (depths.loadUint(252) == low) throw 108;\n','')
 if 'fixed' in flags:
  # First 7-bit digit has only four significant bits. Require those four digest bits
  # to be zero off- and on-chain. Remove that one constant data chain in this new profile.
  s=s.replace('OVER 1 PLDREFIDX CDEPTH 7 STUR\n    SWAP 2 PLDREFIDX CDEPTH 7 STUR BTOS','SWAP 1 PLDREFIDX CDEPTH 7 STUR BTOS')
  s=s.replace('val top = 127 - (digest >> 252);','assert (digest >> 252 == 0) throw 108;\n    val top = 127;').replace('    assert (depths.loadUint(7) == top) throw 108;\n','')
  v=(p/'vectors.js').read_text().replace('return [...data,','return [...data.slice(1),');(p/'vectors.js').write_text(v)
  js=(p/'run.js').read_text().replace('return prepareNonce(', 'return fixedNonce(')
  js='function fixedNonce(start,make){for(let n=start;n<=0xffffffff;n++){const q=make(n);if((q.digest[0]>>4)===0)return q;}throw Error("nonce exhausted");}\n'+js;(p/'run.js').write_text(js)
 if 'sum' in flags:
  # Constrained-domain experimental profile: top four bits zero, total of
  # all 37 complement digits exactly 2413. Sign only the 36 variable digits.
  s=s.replace('12 PUSHINT','11 PUSHINT')
  s=s[:s.index('    assert (depths.loadUint(252)')] + '    assert (sum == 2413) throw 108;\n    assert (depths.preloadUint(252) == low) throw 108;\n}\n'
  s=s.replace('SWAP 1 PLDREFIDX CDEPTH 7 STUR BTOS','OVER 1 PLDREFIDX CDEPTH 7 STUR\n    SWAP 2 PLDREFIDX CDEPTH 7 STUR BTOS')
  v=(p/'vectors.js').read_text();i=v.index('  return [...data.slice(1)');j=v.index(';',i);v=v[:i]+'  return data.slice(1)'+v[j:]
  (p/'vectors.js').write_text(v)
  js=(p/'run.js').read_text().replace('if((q.digest[0]>>4)===0)return q;', 'if((q.digest[0]>>4)===0){let a=BigInt("0x"+q.digest.toString("hex")),s=127;for(let i=0;i<36;i++){s+=127-Number(a&127n);a>>=7n;}if(s===2413)return q;}')
  (p/'run.js').write_text(js)
 if 'arity' in flags:
  s=s.replace('XCTOS 102 THROWIF TUCK','XCTOS DROP TUCK')
 if 'flagidx' in flags:
  for b in (7,8):
   s=s.replace(f'XCTOS 102 THROWIF TUCK\n        0 PLDREFIDX CDEPTH {b} STUR', f'XCTOS OVER SWAP PLDREFVAR s1 s2 XCHG CDEPTH {b} STUR').replace(f'XCTOS 102 THROWIF TUCK\n    0 PLDREFIDX CDEPTH {b} STUR', f'XCTOS OVER SWAP PLDREFVAR s1 s2 XCHG CDEPTH {b} STUR')
 if 'lanes' in flags:
  a=s.index('    val top')
  b=w.bit_length()-1; count=(256+b-1)//b; pad=b*count-256
  mask=sum((w-1)<<(b*j) for j in range(0,count,2))&((1<<256)-1)
  s=s[:a]+f"""    val x = digest ^ 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff;
    val lanes = {mask};
    val sum = {w-(1<<(b-pad))} + ((x & lanes) + ((x >> {b}) & lanes)) % {w*w-1};
    val expected = beginCell().storeUint({(1<<pad)-1},{pad}).storeUint(x,256).storeUint({w*w-1}-sum,{2*b}).toSlice();
    assert (expected.bitsEqual(depths)) throw 108;
}}
"""
 if 'dispatch' in flags or 'final-dispatch' in flags:
  shutil.copy((Path(__file__).resolve().parents[1]/'dispatch.js') if 'final-dispatch' in flags else Path(__file__).with_name('dispatch-initial.js'),p/'dispatch.js')
  js=(p/'run.js').read_text().replace('const code = Cell.fromBase64(', 'const code = require("./dispatch")(Cell.fromBase64(').replace(')).code_boc64,\n);',')).code_boc64,\n));')
  (p/'run.js').write_text(js)
 sp.write_text(s);cp.write_text(c)
 with (p/'log').open('w') as log:
  code=subprocess.run(['acton','build'],cwd=p,stdout=log,stderr=log).returncode
  if code==0:code=subprocess.run(['node','run.js'],cwd=p,stdout=log,stderr=log).returncode
 s=(p/'log').read_text();rows=[json.loads(l) for l in s.splitlines() if l.startswith('{"w"')]
 result=dict(w=w,cache=4**h,name=name,flags=flags,ok=not code,threshold=rows[0]['threshold'] if rows else None,cross=rows[-1]['threshold'] if rows else None)
 print(json.dumps(result),flush=True);return result
if __name__=='__main__':
 rows=json.loads(Path(__file__).with_name("matrix.json").read_text())
 if len(sys.argv)>1:rows=[row for row in rows if row['name'] in sys.argv[1:]]
 assert rows, 'No matching experiments'
 def verify(row):
  cfg=(row['w'], {1:0,4:1,16:2,64:3}[row['cache']], row['name'],row['flags'])
  actual=run(cfg)
  assert actual==row, (actual,row)
 with concurrent.futures.ThreadPoolExecutor(3) as pool:list(pool.map(verify,rows))
