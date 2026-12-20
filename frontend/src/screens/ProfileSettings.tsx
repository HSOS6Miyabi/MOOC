import {useState} from 'react';
import EmailPreferences from '../components/EmailPreferences';
import ProfileForm,{type Profile} from '../components/ProfileForm';
import {PageHeading,Panel} from '../components/ui';
import LocalPasswordForm from '../components/LocalPasswordForm';
import MfaSecurity from '../components/MfaSecurity';
import LoginPasskeyPanel from '../components/LoginPasskeyPanel';

export default function ProfileSettings({onSaved,onSecurityChanged}:{onSaved:(value:Profile)=>void;onSecurityChanged:()=>void}){
 const [profilePending,setProfilePending]=useState(false);
 return <><PageHeading eyebrow="PROFILE" title="个人资料" description="查看账号信息，维护个人资料与联系方式。"/><Panel title="个人资料设置"><ProfileForm onSaved={onSaved} onDirtyChange={setProfilePending}/></Panel><EmailPreferences/><LocalPasswordForm blocked={profilePending}/><Panel title="账号安全"><MfaSecurity mode="manage" onChanged={onSecurityChanged}/><LoginPasskeyPanel/></Panel></>;
}
