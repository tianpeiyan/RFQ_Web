import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';

export function privateIPv4(address) {
  return isIPv4(address) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);
}

function scutil(args, input=''){
  try {
    return execFileSync('/usr/sbin/scutil',args,{
      input,encoding:'utf8',timeout:1500,stdio:['pipe','pipe','ignore']
    }).trim();
  } catch { return ''; }
}

export function localName(){
  const name=scutil(['--get','LocalHostName']).toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name)?name+'.local':null;
}

// macOS identifies this LAN by its router, independently of the DHCP client address.
function serviceState(service){
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(service))return '';
  return scutil([], 'show State:/Network/Service/'+service+'/IPv4\n');
}

export function parseNetwork(text){
  const nic=text.match(/^\s*InterfaceName : (en\d+)$/m)?.[1];
  const signature=text.match(/^\s*NetworkSignatureHash : <data> (0x[a-f0-9]{40,128})$/mi)?.[1];
  const ip=text.match(/^\s*Addresses : <array> \{\s*0 : ([\d.]+)\s*$/m)?.[1];
  if(nic && signature && privateIPv4(ip))return {nic,signature,ip};
}

export function rememberOffice(file, expectedIP){
  const globalState=scutil([], 'show State:/Network/Global/IPv4\n');
  const service=globalState.match(/^\s*PrimaryService : ([a-f0-9-]+)$/mi)?.[1];
  const current=parseNetwork(serviceState(service));
  if(!current || current.ip!==expectedIP)throw Error('请在办公网核对 Mac 的 IPv4 地址后再登记。');
  const {nic,signature}=current;
  writeFileSync(file,JSON.stringify({service,nic,signature})+'\n',{mode:0o600,flag:'wx'});
}

export function officeAddress(profile, read=serviceState){
  const current=parseNetwork(read(profile.service));
  if(current && current.nic===profile.nic && current.signature===profile.signature)return current.ip;
  return null;
}
