export const runtimes={java:{name:'Java',ext:'.java',entry:'Main'},kotlin:{name:'Kotlin 2.5.0',ext:'.kt',entry:'MainKt'},python:{name:'Python 3.15.3',ext:'.py',entry:'main.py'}} as const;
export type Language=keyof typeof runtimes;
export function languageOf(q:{language?:Language}):Language {return q.language??'java';}
export function template(language:Language,entry:string,dependency=false){
 const parts=entry.split('.'); const main=parts.pop()||'Main'; const pkg=parts.join('.');
 if(language==='python')return {name:dependency?'helper.py':entry,content:dependency?'':'print(input())\n'};
 if(language==='kotlin')return {name:dependency?'Helper.kt':[...parts,main.replace(/Kt$/,'')+'.kt'].join('/'),content:dependency?'':(pkg?'package '+pkg+'\n\n':'')+(main.endsWith('Kt')?'fun main() {\n    println(readln())\n}\n':'object '+main+' {\n    @JvmStatic fun main(args: Array<String>) { println(readln()) }\n}\n')};
 return {name:[...parts,main+'.java'].join('/'),content:(pkg?'package '+pkg+';\n\n':'')+'public class '+main+' {\n    public static void main(String[] args) {\n        \n    }\n}\n'};
}
