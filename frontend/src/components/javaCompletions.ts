type Kind='keyword'|'class'|'method'|'property'|'constant';
type Suggestion={label:string;kind:Kind};

const entries=(kind:Kind,labels:string):Suggestion[]=>labels.split(' ').map(label=>({label,kind}));
const roots=[
 ...entries('keyword','abstract assert boolean break byte case catch char class continue default do double else enum extends final finally float for if implements import instanceof int interface long native new package private protected public record return sealed short static super switch synchronized this throw throws transient try var void volatile while yield true false null'),
 ...entries('class','ArrayList Arrays BigDecimal BigInteger Boolean BufferedReader BufferedWriter Character Collections Comparator Deque Double Exception HashMap HashSet IllegalArgumentException InputStreamReader Integer LinkedHashMap LinkedHashSet LinkedList List Long Map Math Objects Optional PriorityQueue Queue Random Scanner Set String StringBuilder System TreeMap TreeSet')
];
const members:Readonly<Record<string,readonly Suggestion[]>>={
 System:[...entries('property','in out err'),...entries('method','arraycopy currentTimeMillis getenv getProperty nanoTime')],
 'System.out':entries('method','print printf println'),
 'System.err':entries('method','print printf println'),
 Math:[...entries('method','abs ceil floor max min pow random round sqrt'),...entries('constant','E PI')],
 Arrays:entries('method','asList binarySearch copyOf copyOfRange equals fill sort stream toString'),
 Collections:entries('method','binarySearch emptyList frequency max min reverse shuffle sort'),
 Objects:entries('method','equals hash isNull nonNull requireNonNull toString'),
 Integer:entries('method','compare parseInt toString valueOf'),
 Long:entries('method','compare parseLong toString valueOf'),
 Double:entries('method','compare isFinite parseDouble toString valueOf'),
 String:entries('method','format join valueOf'),
 List:entries('method','copyOf of'),
 Map:entries('method','copyOf entry of ofEntries'),
 Set:entries('method','copyOf of')
};

// A local vocabulary, not Java type resolution. Do not guess the type of an arbitrary receiver.
export function javaCompletions(line:string,cursor:number,explicit:boolean){
 const before=line.slice(0,cursor);
 if(/\/\/|\/\*|["']/.test(before.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*.*?\*\//g,'')))return null;
 const prefix=before.match(/[A-Za-z0-9_$]+$/)?.[0]??'';
 const from=cursor-prefix.length;
 const after=line.slice(cursor).match(/^[A-Za-z0-9_$]+/)?.[0]??'';
 const receiver=before.slice(0,from).match(/(?:^|[^\w$.])([\w$]+(?:\s*\.\s*[\w$]+)*)\s*\.\s*$/)?.[1]?.replace(/\s+/g,'');
 if(!prefix&&!receiver&&!explicit)return null;
 if(!receiver&&/\.\s*$/.test(before.slice(0,from)))return null;
 const options=(receiver?(Object.prototype.hasOwnProperty.call(members,receiver)?members[receiver]:[]):roots)
  .filter(({label})=>label.toLowerCase().startsWith(prefix.toLowerCase()));
 return options.length?{from,to:cursor+after.length,options}:null;
}

export function sourceCompletions(language:'java'|'kotlin'|'python',line:string,pos:number,explicit:boolean){
 if(language==='java')return javaCompletions(line,pos,explicit);
 const before=line.slice(0,pos);
 if(/["']/.test(before)|| (language==='python'?before.includes('#'):before.includes('//')))return null;
 const prefix=before.match(/[\w]+$/)?.[0]??'',from=pos-prefix.length;
 if(!prefix&&!explicit)return null;
 const receiver=before.slice(0,from).match(/([\w.]+)\.$/)?.[1];
 const words=language==='python'?(receiver==='np'?'array arange asarray concatenate linspace mean reshape sum zeros':receiver==='math'?'ceil floor sqrt gcd':receiver?'':'and as assert async await break class continue def elif else except False finally for from if import in is lambda None not or pass raise return True try while with yield abs enumerate input int len list map print range sorted str sum zip'):(receiver==='System.out'?'print println':receiver?'':'as break class continue data else false for fun if import in interface is null object package private return true val var when while arrayOf listOf mutableListOf print println readln repeat');
 const options=entries('keyword',words).filter(x=>x.label&&x.label.startsWith(prefix));
 return options.length?{from,to:pos+(line.slice(pos).match(/^\w+/)?.[0].length??0),options}:null;
}
