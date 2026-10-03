import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { FILE_STORAGE, LocalEncryptedFileStorage } from './file-storage';
import { FileLinkService } from './file-links';
import { FilesController } from './files.controller';
import { NoScanUploadScanner, UPLOAD_SCANNER } from './upload-scanner';

@Global()
@Module({
  controllers: [FilesController],
  providers: [
    FileLinkService,
    { provide: FILE_STORAGE, inject: [APP_CONFIG], useFactory: (c: AppConfig) => new LocalEncryptedFileStorage(c.fileStorageDir, c.fileEncryptionKey) },
    { provide: UPLOAD_SCANNER, useClass: NoScanUploadScanner },
  ],
  exports: [FileLinkService, FILE_STORAGE, UPLOAD_SCANNER],
})
export class FilesModule {}
