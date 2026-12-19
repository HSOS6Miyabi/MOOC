import {HighlightStyle,syntaxHighlighting} from '@codemirror/language';
import {Decoration,ViewPlugin,type DecorationSet,type EditorView,type ViewUpdate} from '@codemirror/view';
import {tags} from '@lezer/highlight';
import {codeTokenClass,type CodeToken} from './codeTokenRoles';

export type CodeColorSnapshot={text:string;tokens:CodeToken[]};
export function mobileCodeColoring(read:()=>CodeColorSnapshot){
 return ViewPlugin.fromClass(class {
  decorations:DecorationSet=Decoration.none;
  private last:CodeColorSnapshot|undefined;
  constructor(view:EditorView){this.refresh(view);}
  update(update:ViewUpdate){
   if(update.docChanged||read()!==this.last)this.refresh(update.view);
  }
  private refresh(view:EditorView){
   this.last=read();
   const {text,tokens}=this.last;
   this.decorations=view.state.doc.toString()===text
    ?Decoration.set(tokens.map(t=>Decoration.mark({class:codeTokenClass(t)}).range(t.from,t.to)))
    :Decoration.none;
  }
 },{decorations:p=>p.decorations});
}
export const codeMirrorSyntaxColor=syntaxHighlighting(HighlightStyle.define([
 {tag:[tags.keyword,tags.controlKeyword,tags.definitionKeyword,tags.moduleKeyword],color:'var(--sc-keyword)'},
 {tag:[tags.string,tags.special(tags.string),tags.regexp],color:'var(--sc-string)'},
 {tag:[tags.number,tags.bool,tags.null],color:'var(--sc-literal)'},
 {tag:[tags.comment,tags.docComment],color:'var(--sc-comment)'},
 {tag:[tags.operator,tags.punctuation,tags.bracket],color:'var(--sc-text)'},
 {tag:[tags.variableName,tags.propertyName,tags.definition(tags.variableName),tags.function(tags.variableName)],color:'var(--sc-text)'},
 {tag:[tags.typeName,tags.className],color:'var(--sc-type)'},
 {tag:[tags.annotation,tags.meta],color:'var(--sc-annotation)'},
]));
