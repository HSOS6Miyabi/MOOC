import {HighlightStyle,syntaxHighlighting} from '@codemirror/language';
import {Decoration,ViewPlugin,EditorView,type DecorationSet,type ViewUpdate} from '@codemirror/view';
import {tags} from '@lezer/highlight';
import {codeTokenClass,type CodeToken} from './codeTokenRoles';
import {carryCodeTokens} from './codeTokenCarry';

export type CodeColorSnapshot={text:string;tokens:CodeToken[]};
export function mobileCodeColoring(read:()=>CodeColorSnapshot){
 return ViewPlugin.fromClass(class {
  decorations:DecorationSet=Decoration.none;
  selection:DecorationSet=Decoration.none;
  private last:CodeColorSnapshot|undefined;
  constructor(view:EditorView){this.refresh(view);this.refreshSelection(view);}
  update(update:ViewUpdate){
   if(update.docChanged||read()!==this.last)this.refresh(update.view);
   if(update.docChanged||update.selectionSet||update.viewportChanged)this.refreshSelection(update.view);
  }
  private refresh(view:EditorView){
   this.last=read();
   const {text,tokens}=this.last;
   // The editor transaction commits before React publishes its next snapshot.
   const visible=carryCodeTokens(tokens,text,view.state.doc.toString());
   this.decorations=Decoration.set(visible.map(t=>Decoration.mark({class:codeTokenClass(t)}).range(t.from,t.to)));
  }
  private refreshSelection(view:EditorView){
   // CodeMirror's drawSelection hides native selection paint. Mark the visible
   // selected text in place; CSS applies the contrast adaptation only in dark.
   const ranges=[];
   for(const select of view.state.selection.ranges){
    if(select.empty)continue;
    for(const visible of view.visibleRanges){
     const from=Math.max(select.from,visible.from),to=Math.min(select.to,visible.to);
     if(from<to)ranges.push(Decoration.mark({class:'sc-code-selected'}).range(from,to));
    }
   }
   this.selection=Decoration.set(ranges,true);
  }
 },{decorations:p=>p.decorations,provide:p=>EditorView.decorations.of(view=>view.plugin(p)?.selection??Decoration.none)});
}
export const codeMirrorSyntaxColor=syntaxHighlighting(HighlightStyle.define([
 {tag:[tags.keyword,tags.controlKeyword,tags.definitionKeyword,tags.moduleKeyword],color:'var(--sc-keyword)'},
 {tag:[tags.string,tags.special(tags.string),tags.regexp],color:'var(--sc-string)'},
 {tag:[tags.number,tags.bool,tags.null],color:'var(--sc-literal)'},
 {tag:tags.comment,color:'var(--sc-comment)'},
 {tag:tags.docComment,color:'var(--sc-doc-comment)',fontStyle:'italic'},
 {tag:[tags.operator,tags.punctuation,tags.bracket],color:'var(--sc-operator)'},
 {tag:[tags.separator,tags.escape],color:'var(--sc-keyword)'},
 {tag:[tags.variableName,tags.propertyName,tags.definition(tags.variableName),tags.function(tags.variableName)],color:'var(--sc-text)'},
 {tag:[tags.typeName,tags.className],color:'var(--sc-type)'},
 {tag:[tags.annotation,tags.meta],color:'var(--sc-annotation)'},
]));
