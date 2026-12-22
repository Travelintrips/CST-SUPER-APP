import {createServer} from "node:http";
declare const __CP029_BUILD_REVISION__:string;
// Deliberately separate entrypoint. No application, database, secret loader,
// worker, file server, provider SDK, or startup migration is imported.
const allowed=new Set(["PATH","HOME","LANG","LC_ALL","TZ","NODE_ENV","APP_ENV","CP029_STARTUP_MODE","CP029_EXPECTED_SHA"]);
const sha=__CP029_BUILD_REVISION__;
if(process.env.NODE_ENV!=="test"||process.env.APP_ENV!=="test"||
 process.env.CP029_STARTUP_MODE!=="hold"||!(/^[a-f0-9]{40}$/.test(sha))||
 process.env.CP029_EXPECTED_SHA!==sha||Object.keys(process.env).some(k=>!allowed.has(k))){
 console.error("CP029_HOLD_STARTUP_DENIED");
 process.exit(78);
}
const body=JSON.stringify({release:"HOLD",applicationReady:false,sourceSha:sha,migrations:"NOT_STARTED",workers:"NOT_STARTED",outbound:"NOT_STARTED",deploymentAllowed:false,approvalAllowed:false});
const server=createServer({requestTimeout:5000,headersTimeout:3000,maxHeaderSize:8192},(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 res.setHeader("Content-Type","application/json");
 res.setHeader("X-Content-Type-Options","nosniff");
 if(req.method!=="GET"){res.writeHead(405,{Allow:"GET"}).end('{"error":"method_not_allowed"}');return}
 if(req.url!=="/api/health/cp029-hold"){res.writeHead(404).end('{"error":"not_found"}');return}
 res.writeHead(200).end(body);
});
server.on("error",()=>{console.error("CP029_HOLD_STARTUP_DENIED");process.exit(78)});
server.listen(0,"127.0.0.1",()=>{
 const address=server.address();
 if(!address||typeof address==="string"||address.address!=="127.0.0.1"){server.close();process.exit(78)}
 console.log(JSON.stringify({marker:"CP029_HOLD_LOOPBACK_LISTEN",port:address.port,sha}));
});
process.once("SIGTERM",()=>server.close(()=>process.exit(0)));
