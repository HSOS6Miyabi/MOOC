import LocalPasswordForm from '../components/LocalPasswordForm';
import ProfileForm,{type Profile} from '../components/ProfileForm';
import {PageHeading,Panel} from '../components/ui';

export default function ProfileSettings({onSaved}:{onSaved:(value:Profile)=>void}){
 return <><PageHeading eyebrow="PROFILE" title="个人资料" description="查看账号信息，维护个人资料与联系方式。"/><Panel title="个人资料设置"><ProfileForm onSaved={onSaved}/></Panel><LocalPasswordForm/></>;
}
