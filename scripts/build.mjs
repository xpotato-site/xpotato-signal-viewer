import {copyFileSync,existsSync,mkdirSync,readFileSync,readdirSync} from 'node:fs';
const src=new URL('../src/',import.meta.url),dist=new URL('../dist/',import.meta.url);
const names=['index.html','app.mjs','model.mjs','style.css'];
if(!process.argv.includes('--check')){mkdirSync(dist,{recursive:true});for(const name of names)copyFileSync(new URL(name,src),new URL(name,dist));}
if(!existsSync(dist))throw new Error('dist is absent');
if(readdirSync(dist).sort().join()!==[...names].sort().join())throw new Error('unexpected file set in dist');
for(const name of names)if(!readFileSync(new URL(name,src)).equals(readFileSync(new URL(name,dist))))throw new Error(name+' differs: run node scripts/build.mjs');
console.log(names.length+' source and release files are byte-identical');
