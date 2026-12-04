from pathlib import Path
import shutil,subprocess
import os
src=Path(__file__).resolve().parents[3]
out=Path(os.environ['TON_GAS_LAB']).resolve() / 'radix'
out.mkdir(parents=True, exist_ok=True)
for w,h in [(256,3),(128,3),(128,2),(128,1),(128,0),(64,3),(64,2),(64,1),(64,0)]:
 if os.environ.get("TON_GAS_RADIX") and str(w)!=os.environ["TON_GAS_RADIX"]:continue
 p=out/f'w{w}-h{h}'; p.mkdir(exist_ok=True)
 shutil.copytree(src/'contracts',p/'contracts',dirs_exist_ok=True)
 for f in ('Acton.toml','vectors.js','gas-config.js','cache-size.js','cache-trace.js','config-109640925.boc'):shutil.copy(src/f,p/f)
 if not (p/'node_modules').exists():(p/'node_modules').symlink_to(src/'node_modules')
 n=2*h; bl=10-n
 sig=(p/'contracts/cache-signature.tolk').read_text()
 if w!=256:
  b=w.bit_length()-1; count=(256+b-1)//b; lowbits=(count-1)*b
  sig=sig.replace('11 PUSHINT',f'{(count+2)//3-1} PUSHINT').replace('8 STUR',f'{b} STUR').replace(f'XCTOS 102 THROWIF 0 PLDREFIDX CDEPTH {b} STUR BTOS',f'''XCTOS 102 THROWIF TUCK
    0 PLDREFIDX CDEPTH {b} STUR
    OVER 1 PLDREFIDX CDEPTH {b} STUR
    SWAP 2 PLDREFIDX CDEPTH {b} STUR BTOS''')
  mask=sum((w-1)<<(b*j) for j in range(0,count-1,2))
  sig=sig[:sig.index('    val low')]+f'''    val top = {w-1} - (digest >> {lowbits});
    val low = (~digest) & ((1 << {lowbits}) - 1);
    val lanes = {mask};
    val sum = top + ((low & lanes) + ((low >> {b}) & lanes)) % {w*w-1};
    assert (depths.loadUint({b}) == top) throw 108;
    assert (depths.loadUint({lowbits}) == low) throw 108;
    assert (depths.preloadUint({2*b}) == {w*w-1} - sum) throw 108;
}}
'''
  (p/'contracts/cache-signature.tolk').write_text(sig)
 c=(p/'contracts/Cached256.tolk').read_text().replace('base: uint4',f'base: uint{bl}').replace('st.loadUint(4)',f'st.loadUint({bl})').replace('storeUint(block, 4)',f'storeUint(block, {bl})').replace('body.loadUint(4)',f'body.loadUint({bl})').replace('val block = key >> 6;',f'val block = key >> {n};')
 a=c.index('    c = indexedRef');z=c.index('    verifyChains',a)
 c=c[:a]+''.join('    c = indexedRef(ordinary(c), lowPair('+('key' if j==0 else f'key >> {j}')+'));\n' for j in reversed(range(0,n,2)))+c[z:]
 a=c.index('    c = indexedRef',c.index('fun blockHeader'));z=c.index('    return beginCell',a)
 c=c[:a]+''.join('    c = indexedRef(ordinary(c), '+(f'block >> {j}' if j==bl-2 else ('lowPair(block)' if j==0 else f'lowPair(block >> {j})'))+');\n' for j in reversed(range(0,bl,2)))+c[z:]
 (p/'contracts/Cached256.tolk').write_text(c)
 s=(src/'cache-bench.js').read_text().split('async function main()')[0].replace('key("Strict256"',f'key("Strict{w}"').replace('[17, 62, 63, 64, 65, 128, 1007, 1008]',f'[17, 62, 63, 64, 65, 128, 1007, 1008, 0, {4**h}]').replace('blocks = levels[3]',f'blocks = levels[{h}]').replace('storeUint(base, 4)',f'storeUint(base, {bl})').replace('blocks[index >> 6]',f'blocks[index >> {n}]').replace('    3,\n    index,',f'    {h},\n    index,').replace('master, 2, block',f'master, {5-h}, block').replace('opts.claim ?? block, 4',f'opts.claim ?? block, {bl}')
 s+=f'''
(async()=>{{
 const idx={4**h}, chain=await chainAt(60000,genesis);
 await execute(chain,'bootstrap',fill(0),null);
 await execute(chain,'fill',fill(1),null);
 const m=signed(0,0), x=signed(1,idx);
 const a=await execute(chain,'hit',m,60000);
 const b=await execute(chain,'cross',x,60000);
 for(const credit of [...new Set([10000,a.threshold,a.threshold-1])]) await execute(await chainAt(credit), 'credit'+credit,m,credit,credit<a.threshold ? -14:0);
 await execute(await chainAt(10000,data(1,1,0,header(blocks[1]))),'cross10000',x,10000,b.threshold>10000?-14:0);
 const neg=await chainAt(60000);await execute(neg,'checksum',signed(0,0,{{badChecksum:true}}),60000,108);
 for(const r of [a,b])console.log(JSON.stringify({{w:{w},h:{h},...r}}));
}})().catch(e=>{{console.error(e);process.exitCode=1;}});
'''
 (p/'run.js').write_text(s)
 subprocess.run(['acton','build'],cwd=p,check=True,stdout=subprocess.DEVNULL)
 with (p/'measurement.jsonl').open('w') as f:subprocess.run(['node','run.js'],cwd=p,stdout=f,check=True)
