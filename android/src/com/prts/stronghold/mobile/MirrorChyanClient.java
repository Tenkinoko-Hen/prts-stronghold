package com.prts.stronghold.mobile;

import java.io.*;
import java.math.BigInteger;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.regex.*;
import org.json.JSONObject;

final class MirrorChyanClient {
    interface Config { JSONObject read() throws Exception; }
    interface Secret { String get(); void set(String value); }
    interface Transport { HttpURLConnection open(URL url) throws IOException; }
    private final Config config;
    private final Secret secret;
    private final Transport transport;
    private final File dir;
    private final String nativeVersion, apiBase, product;
    private final boolean local;
    private volatile JSONObject state;
    private JSONObject platform;
    private String cdk, configKey, downloadUrl, hash;
    private File staged;
    private boolean busy;
    private static final Pattern VERSION=Pattern.compile("^[vV]?(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-([A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*))?(?:\\+[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*)?$");
    MirrorChyanClient(Config config,Secret secret,Transport transport,File dir,String product,String nativeVersion,String apiBase,boolean local) {
        this.config=config; this.secret=secret; this.transport=transport; this.dir=dir; this.nativeVersion=nativeVersion;
        this.apiBase=apiBase; this.local=local; this.product=product; refresh();
    }
    private synchronized void put(String key,Object value) {
        try { state.put(key,value==null?JSONObject.NULL:value); } catch(Exception e) { throw new IllegalStateException(e); }
    }
    private synchronized void clear() {
        state=new JSONObject(); downloadUrl=hash=null; staged=null;
        for(String key:"projectUrl cdkExpiredAt latestVersion releaseNote filesize errorCode error stagedFileName lastCheckedAt".split(" ")) put(key,null);
        for(String key:"hasUpdate canDownload needsInstallPermission".split(" ")) put(key,false);
        for(String key:"downloadProgress downloadedBytes totalBytes".split(" ")) put(key,0);
        put("status","idle");
    }
    private static String https(String value) {
        try { URI u=new URI(value); if ("https".equalsIgnoreCase(u.getScheme()) && u.getHost()!=null && u.getUserInfo()==null) return u.toString(); }
        catch(Exception ignored) {} return null;
    }
    private void refresh() {
        JSONObject root=null;
        try { root=config.read(); } catch(Exception ignored) {}
        if(root==null) root=new JSONObject();
        applyConfig(root);
    }
    private synchronized void applyConfig(JSONObject root) {
        String key=root.toString(), value=secret.get().trim();
        if(key.equals(configKey)&&value.equals(cdk)) return;
        configKey=key; cdk=value; clear();
        platform=root.optJSONObject("android"); if(platform==null) platform=new JSONObject();
        put("configured",platform.optString("rid").matches("[A-Za-z0-9._-]{1,64}"));
        String channel=platform.optString("channel");
        put("channel",Arrays.asList("stable","beta","alpha").contains(channel)?channel:"stable");
        String website=https(root.optString("websiteUrl")); if(website==null) website="https://mirrorchyan.com";
        String source=platform.optString("source");
        put("purchaseUrl",website+(source.isEmpty()?"":(website.contains("?")?"&":"?")+"source="+encode(source)));
        put("projectUrl",https(root.optString("projectUrl")));
        put("hasCdk",!cdk.isEmpty()); put("cdkMasked",cdk.isEmpty()?"":cdk.length()<8?"••••••":cdk.substring(0,2)+"••••"+cdk.substring(cdk.length()-2));
    }
    synchronized JSONObject snapshot() {
        try { return new JSONObject(state.toString()); } catch(Exception e) { throw new IllegalStateException(e); }
    }
    void setCdk(String value) {
        synchronized(this){ if(busy)return; busy=true; }
        try { secret.set(value==null?"":value.trim()); refresh(); } finally { synchronized(this){busy=false;} }
    }
    synchronized File stagedFile() throws IOException {
        if (staged == null) return null;
        if (!staged.isFile() || !staged.equals(staged.getCanonicalFile()) || !dir.equals(staged.getParentFile())) throw new IOException();
        return staged;
    }
    synchronized void permission(boolean needed) { put("needsInstallPermission",needed); }
    synchronized void installFailed() { put("error","无法启动安装程序"); put("status","error"); }
    static String redactSecrets(String text,String cdk) {
        String s=text.replaceAll("(?i)https?://[^\\s]*(?:mirrorchyan|\\?)[^\\s]*","[已隐藏]").replaceAll("(?i)cdk=[^&\\s]+","cdk=[已隐藏]");
        return cdk.isEmpty()?s:s.replace(cdk,"[已隐藏]");
    }
    private static Matcher version(String s) {
        Matcher m=VERSION.matcher(s);
        if(!m.matches()) throw new IllegalArgumentException("版本格式无效");
        if(m.group(4)!=null) for(String id:m.group(4).split("\\.")) if(id.matches("0[0-9]+")) throw new IllegalArgumentException("版本格式无效");
        return m;
    }
    private static int part(String a,String b) {
        boolean an=a.matches("[0-9]+"),bn=b.matches("[0-9]+");
        if(an&&bn) return new BigInteger(a).compareTo(new BigInteger(b));
        return an!=bn?(an?-1:1):a.compareTo(b);
    }
    static int compareSemver(String a,String b) {
        Matcher x=version(a),y=version(b);
        for(int i=1;i<=3;i++){int n=part(x.group(i),y.group(i)); if(n!=0)return n;}
        String l=x.group(4),r=y.group(4);
        if(l==null||r==null)return l==r?0:l==null?1:-1;
        String[] ls=l.split("\\."),rs=r.split("\\.");
        for(int i=0;i<Math.min(ls.length,rs.length);i++){int n=part(ls[i],rs[i]); if(n!=0)return n;}
        return Integer.compare(ls.length,rs.length);
    }
    static String errorMessage(int code) {
        switch(code) {
        case 7001:return "CDK 已过期"; case 7002:return "CDK 无效"; case 7003:return "CDK 今日下载次数已达上限";
        case 7004:return "CDK 与当前应用不匹配"; case 7005:return "CDK 已被封禁，联系 Mirror酱 售后 QQ 群 995458883";
        case 8001:return "当前平台或通道暂无可用更新，请使用其他下载渠道";
        case 8009:return "流程测试 CDK 不支持实际下载，请换用正式 CDK";
        case 1001:case 8002:case 8003:case 8004:return "更新参数配置异常，请使用其他下载渠道";
        default:return code<0?"Mirror酱 服务异常":"Mirror酱 请求失败";
        }
    }
    private static final class Business extends IOException {
        final int code; Business(int code){super(errorMessage(code));this.code=code;}
    }
    private static String encode(String s) {
        try { return URLEncoder.encode(s,"UTF-8"); } catch(UnsupportedEncodingException impossible){throw new AssertionError(impossible);}
    }
    private static int remainingMillis(long deadline) throws SocketTimeoutException {
        long remaining = deadline - System.nanoTime();
        if (remaining <= 0) throw new SocketTimeoutException();
        return (int)Math.max(1, remaining / 1000000);
    }
    private HttpURLConnection request(String address,boolean api,long deadline) throws IOException {
        URL u=new URL(address);
        for(int i=0;i<=5;i++) {
            if(u.getUserInfo()!=null || !(https(u.toString())!=null || (local && "http".equals(u.getProtocol()) && Arrays.asList("127.0.0.1","localhost","[::1]").contains(u.getHost())))) throw new IOException();
            HttpURLConnection c=transport.open(u);
            try {
                int timeout=api?remainingMillis(deadline):30000;
                c.setInstanceFollowRedirects(false); c.setConnectTimeout(timeout); c.setReadTimeout(timeout);
                int code=c.getResponseCode();
                if(!Arrays.asList(301,302,303,307,308).contains(code)) return c;
                URL next=new URL(u,c.getHeaderField("Location"));
                if(api&&(!u.getProtocol().equals(next.getProtocol())||!u.getHost().equals(next.getHost())||u.getPort()!=next.getPort()))throw new IOException();
                u=next;
            } catch(IOException | RuntimeException e) { c.disconnect(); throw e; }
            c.disconnect();
        }
        throw new IOException();
    }
    private JSONObject body(HttpURLConnection c,int status,long deadline) throws Exception {
        try(InputStream in=status>=400?c.getErrorStream():c.getInputStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()) {
            if(in==null)throw new IOException();
            byte[] buf=new byte[8192]; int n;
            while(true) {
                if(deadline!=0)c.setReadTimeout(remainingMillis(deadline));
                n=in.read(buf);
                if(n==-1)break;
                if(out.size()+n>1048576)throw new IOException();
                out.write(buf,0,n);
            }
            JSONObject b=new JSONObject(out.toString("UTF-8")); Object raw=b.get("code");
            if(!(raw instanceof Number) || ((Number)raw).doubleValue()!=((Number)raw).intValue())throw new IOException();
            int code=((Number)raw).intValue(); if(code!=0)throw new Business(code);
            if(status<200||status>=300)throw new IOException();
            return b.getJSONObject("data");
        }
    }
    private void latest() throws Exception {
        synchronized(this){configKey=null;} refresh();
        if(!state.optBoolean("configured"))return;
        put("status","checking"); put("lastCheckedAt",Instant.now().toString());
        StringBuilder address=new StringBuilder(apiBase+"/api/resources/"+encode(platform.getString("rid"))+"/latest?channel="+state.getString("channel"));
        for(String k:Arrays.asList("os","arch","user_agent","cdk")){
            String v="cdk".equals(k)?cdk:platform.optString("user_agent".equals(k)?"userAgent":k);
            if(!v.isEmpty() && !("user_agent".equals(k)&&"mirrorchyan_web".equals(v)))address.append('&').append(k).append('=').append(encode(v));
        }
        long deadline=System.nanoTime()+12000000000L;
        HttpURLConnection c=request(address.toString(),true,deadline);
        JSONObject d; try { d=body(c,c.getResponseCode(),deadline); } finally { c.disconnect(); }
        String v=d.getString("version_name").replaceFirst("^[vV]","");
        boolean newer=compareSemver(v,nativeVersion)>0; put("latestVersion",v); put("hasUpdate",newer);
        if(!d.isNull("release_note")) put("releaseNote",redactSecrets(d.getString("release_note"),cdk));
        if(d.optLong("filesize")>0) put("filesize",d.optLong("filesize"));
        long expires=d.optLong("cdk_expired_time"); if(expires>0) put("cdkExpiredAt",expires<100000000000L?expires*1000:expires);
        String link=d.optString("url","");
        if(newer && (https(link)!=null || (local && link.startsWith("http://"))) && d.optString("sha256").matches("(?i)[a-f0-9]{64}")){
            downloadUrl=link; hash=d.getString("sha256"); put("canDownload",true);
        }
        put("status",newer?"available":"up-to-date");
    }
    private void transfer() throws Exception {
        if(downloadUrl==null)return;
        staged=null; put("stagedFileName",null);
        for(int attempt=0;attempt<2;attempt++){
            put("status","downloading"); put("error",null); put("errorCode",null);
            HttpURLConnection c=request(downloadUrl,false,0);
            File temp=null;
            try {
                int status=c.getResponseCode();
                if(status<200||status>=300){
                    try{body(c,status,0);}catch(Business e){throw e;}catch(Exception ignored){}
                    if(attempt==0&&(status==403||status==410)){ latest(); if(downloadUrl!=null)continue; return; }
                    throw new IOException();
                }
                if(!dir.mkdirs()&&!dir.isDirectory())throw new IOException();
                if(!dir.getCanonicalFile().equals(dir.getAbsoluteFile()))throw new IOException();
                temp=File.createTempFile("mirror-",".part",dir);
                MessageDigest digest=MessageDigest.getInstance("SHA-256"); long bytes=0,total=c.getContentLengthLong();
                if(total<=0)total=state.optLong("filesize",0); put("totalBytes",total); put("downloadProgress",0); put("downloadedBytes",0);
                try(InputStream in=c.getInputStream();OutputStream out=new FileOutputStream(temp)){
                    byte[] buf=new byte[65536]; int n;
                    while((n=in.read(buf))!=-1){out.write(buf,0,n); digest.update(buf,0,n); bytes+=n;
                        put("downloadedBytes",bytes); if(total>0)put("downloadProgress",Math.min(99,100*bytes/total));}
                }
                String actual=String.format(Locale.ROOT,"%064x",new BigInteger(1,digest.digest()));
                if(!actual.equalsIgnoreCase(hash))throw new IOException();
                File dest=new File(dir,product.replaceAll("[^A-Za-z0-9_-]","-")+"-v"+state.getString("latestVersion").replaceAll("[^A-Za-z0-9.-]","-")+".apk");
                Files.move(temp.toPath(),dest.toPath(),StandardCopyOption.REPLACE_EXISTING);
                synchronized(this){staged=dest; put("status","ready"); put("downloadProgress",100); put("stagedFileName",dest.getName());} return;
            } finally { c.disconnect(); if(temp!=null) Files.deleteIfExists(temp.toPath()); }
        }
    }
    void execute(boolean download) {
        synchronized(this){if(busy)return; busy=true;}
        try { refresh(); if(download)transfer();else latest(); }
        catch(Exception e){put("status","error");put("errorCode",e instanceof Business?((Business)e).code:null);
            put("error",e instanceof Business?e.getMessage():"更新操作失败，请检查网络、文件权限或安装包完整性");}
        finally{synchronized(this){busy=false;}}
    }
}
