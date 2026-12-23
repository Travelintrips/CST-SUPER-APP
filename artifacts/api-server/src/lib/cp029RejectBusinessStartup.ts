// A HOLD request may never enter business startup. The isolated
// cp029-hold-preview entrypoint is intentionally not an alias of this app.
if(process.env.CP029_STARTUP_MODE!==undefined){
 throw new Error("CP029_BUSINESS_STARTUP_DENIED");
}
export {};
