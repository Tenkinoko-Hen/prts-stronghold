package com.prts.stronghold.mobile;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

public final class ApkUpdateProvider extends ContentProvider {
    static final String MIME = "application/vnd.android.package-archive";
    static File resolve(File root, String name) throws IOException {
        if (name == null || !name.matches("[A-Za-z0-9._-]+\\.apk") || name.contains(".."))
            throw new IOException("安装包文件名无效");
        File file = new File(root, name);
        if (!root.getAbsoluteFile().equals(root.getCanonicalFile()) ||
            !file.getAbsoluteFile().equals(file.getCanonicalFile()) || !file.isFile())
            throw new IOException("安装包路径无效");
        return file;
    }
    private File file(Uri uri) throws FileNotFoundException {
        if (!"content".equals(uri.getScheme()) || !(getContext().getPackageName()+".apkprovider").equals(uri.getAuthority())
                || uri.getPathSegments().size()!=1) throw new FileNotFoundException();
        try { return resolve(new File(getContext().getCacheDir().getCanonicalFile(),"mirrorchyan-updates"),uri.getLastPathSegment()); }
        catch (IOException e) { throw new FileNotFoundException("安装包不存在"); }
    }
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return MIME; }
    @Override public Cursor query(Uri uri, String[] projection,String selection,String[] args,String order) {
        File file;
        try { file=file(uri); } catch(IOException e) { throw new IllegalArgumentException("无效安装包"); }
        if(projection==null) projection=new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE};
        List<String> cols=new ArrayList<>(); List<Object> values=new ArrayList<>();
        for(String col:projection) {
            if(OpenableColumns.DISPLAY_NAME.equals(col)) { cols.add(col); values.add(file.getName()); }
            if(OpenableColumns.SIZE.equals(col)) { cols.add(col); values.add(file.length()); }
        }
        MatrixCursor cursor=new MatrixCursor(cols.toArray(new String[0])); cursor.addRow(values); return cursor;
    }
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
        if(!"r".equals(mode)) throw new FileNotFoundException("仅允许读取");
        return ParcelFileDescriptor.open(file(uri),ParcelFileDescriptor.MODE_READ_ONLY);
    }
    @Override public Uri insert(Uri uri,ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri,ContentValues values,String selection,String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri,String selection,String[] args) { throw new UnsupportedOperationException(); }
}
