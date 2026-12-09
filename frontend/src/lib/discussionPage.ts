export type DiscussionCursor={time:string;id:string};
type DatedComment={id:string;created_at:string};

function microseconds(value:string):number{
 const fraction=value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1]??'';
 return Number(fraction.padEnd(6,'0').slice(3,6));
}

export function compareDiscussionComments(a:DatedComment,b:DatedComment):number{
 return Date.parse(a.created_at)-Date.parse(b.created_at)||microseconds(a.created_at)-microseconds(b.created_at)||(a.id<b.id?-1:a.id>b.id?1:0);
}

export function mergeDiscussionComments<T extends DatedComment>(previous:T[],incoming:T[]):T[]{
 const byId=new Map(previous.map(comment=>[comment.id,comment]));
 for(const comment of incoming)byId.set(comment.id,comment);
 return [...byId.values()].sort(compareDiscussionComments);
}

export function discussionQuery(kind:string,itemId?:string,before?:DiscussionCursor,commentId?:string):string{
 const params=new URLSearchParams({target_kind:kind,newest:'true',limit:'100'});
 if(itemId)params.set('item_id',itemId);
 if(before){params.set('before_time',before.time);params.set('before_id',before.id);}
 if(commentId)params.set('comment_id',commentId);
 return params.toString();
}

export function mergeDiscussionAttachments<T extends {id:string}>(previous:T[],incoming:T[]):T[]{
 const byId=new Map(previous.map(asset=>[asset.id,asset]));
 for(const asset of incoming)byId.set(asset.id,asset);
 return [...byId.values()];
}
