export type SsoProtocol='cas'|'oidc'|'saml'|'oauth2';
export type SsoAppearance={label?:string;logo?:string;background?:string;foreground?:string};
export type SsoAppearances=Record<string,SsoAppearance>;
export const defaultSsoBackground='#164844';
export const defaultSsoForeground='#e5faf5';
export const validColor=(value:unknown):value is string=>typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value);
export const safeColor=(value:unknown,fallback:string)=>validColor(value)?value.toLowerCase():fallback;
export function luminance(color:string){
 const values=[1,3,5].map(i=>{const value=parseInt(color.slice(i,i+2),16)/255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;});
 return .2126*values[0]+.7152*values[1]+.0722*values[2];
}
export function colorContrast(first:string,second:string){
 const a=luminance(first),b=luminance(second);
 return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}
export function contrastingText(background:string){
 return colorContrast(background,'#ffffff')>=colorContrast(background,'#000000')?'#ffffff':'#000000';
}
export function loginColors(accent?:string,background?:string){
 const panel=safeColor(background,'#101e2f');
 const primary=safeColor(accent,'#78e6d3');
 const safePanel=colorContrast(panel,'#a8bfd4')>=4.5?panel:'#101e2f';
 return {panel:safePanel,primary,primaryText:validColor(accent)?contrastingText(primary):'#0c2435',customAccent:validColor(accent),promoAccent:colorContrast(primary,'#10283c')>=4.5?primary:'#8de5d5',focus:colorContrast(primary,safePanel)>=3?primary:'#9de9dd'};
}
export function appearanceColors(appearance?:SsoAppearance){
 const background=safeColor(appearance?.background,defaultSsoBackground),foreground=safeColor(appearance?.foreground,defaultSsoForeground);
 return {background,foreground,contrast:colorContrast(background,foreground)};
}
export const validLogo=(value:unknown):value is string=>typeof value==='string'&&value.length<='data:image/avif;base64,'.length+Math.ceil(64*1024/3)*4&&/^data:image\/avif;base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
export function parseAppearances(raw:string):SsoAppearances{
 try{const value=JSON.parse(raw||'{}');if(value&&typeof value==='object'&&!Array.isArray(value))return Object.fromEntries(Object.entries(value).filter(([,item])=>item&&typeof item==='object'&&!Array.isArray(item))) as SsoAppearances;}catch{}
 return {};
}
