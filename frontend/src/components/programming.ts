export const runtimes={java:{name:'Java',ext:'.java',entry:'Main'},kotlin:{name:'Kotlin 2.5.0',ext:'.kt',entry:'MainKt'},python:{name:'Python 3.15.3',ext:'.py',entry:'main.py'}} as const;
export type Language=keyof typeof runtimes;
export function languageOf(q:{language?:Language}):Language {return q.language??'java';}
export function template(language:Language,entry:string,dependency=false){
 const parts=entry.split('.'); const main=parts.pop()||'Main'; const pkg=parts.join('.');
 if(language==='python')return {name:dependency?'helper.py':entry,content:dependency?'':'print(input())\n'};
 if(language==='kotlin')return {name:dependency?'Helper.kt':[...parts,main.replace(/Kt$/,'')+'.kt'].join('/'),content:dependency?'':(pkg?'package '+pkg+'\n\n':'')+(main.endsWith('Kt')?'fun main() {\n    println(readln())\n}\n':'object '+main+' {\n    @JvmStatic fun main(args: Array<String>) { println(readln()) }\n}\n')};
 return {name:[...parts,main+'.java'].join('/'),content:(pkg?'package '+pkg+';\n\n':'')+'public class '+main+' {\n    public static void main(String[] args) {\n        \n    }\n}\n'};
}

// The teacher endpoints provide canonical language:JDK tuples. Old servers or
// temporarily unavailable capability metadata offer only the Java 21 baseline.
export function offeredJudgeTargets(offered: unknown, language: Language): (21|25)[] {
 const keys = Array.isArray(offered) ? offered : [];
 return ([21, 25] as const).filter(target => {
  if (language === 'java' && target === 21) return true;
  if (language === 'python' && target !== 21) return false;
  return keys.includes(language + ':' + target);
 });
}

export function judgeQuestionOffered(question: {type?:unknown;language?:unknown;jdk_target?:unknown}, offered:unknown): boolean {
 if (question.type !== 'java') return true;
 const language = question.language;
 if (language !== undefined && language !== 'java' &&
     language !== 'kotlin' && language !== 'python') return false;
 const target = question.jdk_target ?? 21;
 return (target === 21 || target === 25) && offeredJudgeTargets(offered, language ?? 'java').includes(target);
}
