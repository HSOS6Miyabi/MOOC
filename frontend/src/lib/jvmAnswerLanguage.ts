// Answer language is explicit and separate from the syntax of the file being edited.
export type JvmAnswerLanguage='java'|'kotlin';
const jvmLanguages:readonly JvmAnswerLanguage[]=['java','kotlin'];
export const jvmSourceExtensions=['.java','.kt'] as const;
export function isJvmAnswerLanguage(value:unknown):value is JvmAnswerLanguage{
 return value==='java'||value==='kotlin';
}
// The API only advertises the pair when the question's JDK and judge can run
// both choices. Old API responses must not show a purely client-side switch.
export function supportsJvmAnswers(questionLanguage:unknown,offered:unknown){
 return isJvmAnswerLanguage(questionLanguage)&&Array.isArray(offered)&&jvmLanguages.every(language=>offered.includes(language));
}
export function jvmSourceLanguage(name:string):JvmAnswerLanguage|undefined{
 return name.endsWith('.java')?'java':name.endsWith('.kt')?'kotlin':undefined;
}
export function explicitAnswerLanguage(questionLanguage:unknown,chosen:unknown):JvmAnswerLanguage|undefined{
 return isJvmAnswerLanguage(questionLanguage)&&isJvmAnswerLanguage(chosen)&&chosen!==questionLanguage?chosen:undefined;
}
