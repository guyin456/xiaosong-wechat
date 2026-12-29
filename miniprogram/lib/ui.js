const theme = require('./theme');
function toast(title) {
  wx.showToast({ title, icon: 'none', duration: 2800 });
}
function message(title, content) {
  return new Promise((resolve) => wx.showModal({ title, content, confirmColor: theme.primary, showCancel: false, complete: resolve }));
}
function confirm(title, content, confirmText = '确定') {
  return new Promise((resolve) =>
    wx.showModal({
      title,
      content,
      confirmText,
      confirmColor: theme.primary,
      success: (r) => resolve(!!r.confirm),
      fail: () => resolve(false),
    }),
  );
}
function files(extensions, count = 1) {
  return new Promise((resolve, reject) =>
    wx.chooseMessageFile({
      count,
      type: 'file',
      extension: extensions,
      success: (r) => resolve(r.tempFiles),
      fail: (e) =>
        /cancel/i.test(e.errMsg || '') ? resolve([]) : reject(new Error('未能选择聊天文件，请稍后重试。')),
    }),
  );
}
function read(filePath, encoding) {
  return new Promise((resolve, reject) =>
    wx.getFileSystemManager().readFile({
      filePath,
      ...(encoding ? { encoding } : {}),
      success: (r) => resolve(r.data),
      fail: () => reject(new Error('文件无法读取，请重新选择。')),
    }),
  );
}
const statementFiles = () => files(['csv', 'tsv', 'xlsx', 'xls', 'pdf', 'zip'], 6);
const id = () => 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
function shareBackup(label, data) {
  return shareFile(label,'json',JSON.stringify(data));
}
async function shareFile(label,ext,data) {
  if (!wx.shareFileMessage) throw new Error('微信版本不支持分享文件。');
  const fs = wx.getFileSystemManager(),
    fileName = label + '-' + new Date().toISOString().slice(0, 10) + '.' + ext,
    filePath = wx.env.USER_DATA_PATH + '/' + id() + '.' + ext;
  await new Promise((resolve, reject) =>
    fs.writeFile({
      filePath,
      data,
      encoding: 'utf8',
      success: resolve,
      fail: () => reject(new Error('手机空间不足，文件写入失败。')),
    }),
  );
  try {
    await new Promise((resolve, reject) =>
      wx.shareFileMessage({
        filePath,
        fileName,
        success: resolve,
        fail: (e) =>
          /cancel/i.test(e.errMsg || '') ? resolve() : reject(new Error('微信暂时无法分享文件。')),
      }),
    );
  } finally {
    fs.unlink({ filePath, fail: () => {} });
  }
}
module.exports = { shareFile, shareBackup, toast, message, confirm, files, statementFiles, read, id };
