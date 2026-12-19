'use strict';

// Deliberately validate the spelling before URL normalization. Require a
// dedicated local fixture, not a production URL or a forwarded session.
function fixtureHttpOrigin(input,label){
 const invalid=()=>new TypeError(label+' must be an HTTP loopback origin (127.0.0.1, localhost, or [::1]) without credentials or a path, query, or fragment.');
 if(typeof input!=='string'||input!==input.trim()||
    !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?\/?$/i.test(input))throw invalid();
 let parsed;
 try{parsed=new URL(input);}catch{throw invalid();}
 if(parsed.port==='0')throw invalid();
 return parsed.origin;
}

module.exports={fixtureHttpOrigin};
