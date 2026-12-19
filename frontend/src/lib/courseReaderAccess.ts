// The legacy directory flag is only a reason to recheck, never permission
// to load external images from the snapshot. Unscoped legacy content keeps
// working with managed assets, while block-based reading still requires scope.
export function courseReaderAccess(blocks:unknown,collectionId?:string,legacyCourseHint=false){
 if(Array.isArray(blocks))return collectionId?'verify':'unavailable';
 return collectionId&&legacyCourseHint?'verify':'managed-only';
}

// Call only with the kind from a successfully refreshed, matched collection.
export function externalImagesForVerifiedCollection(kind:unknown):boolean {
 return kind==='course';
}
