import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import * as _ from 'lodash-es';
import { Observable, of } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

import { Directory, File, Folder } from '../../model';
import { FileCommand, OctoprintFile, OctoprintFolder } from '../../model/octoprint';
import { ConfigService } from '../../services/config.service';
import { ConversionService } from '../../services/conversion.service';
import { NotificationService } from '../../services/notification.service';
import { FilesService } from './files.service';

@Injectable({
  providedIn: 'root',
})
export class FilesOctoprintService implements FilesService {
  private loadedFile = false;

  public constructor(
    private configService: ConfigService,
    private notificationService: NotificationService,
    private http: HttpClient,
    private conversionService: ConversionService,
  ) {}

  public getFolderContent(folderPath?: string): Observable<Directory> {
    return this.http
      .get(
        this.configService.getApiURL('files' + (folderPath === '/' ? '' : folderPath)),
        this.configService.getHTTPHeaders(),
      )
      .pipe(
        map(response => {
          if (Object.prototype.hasOwnProperty.call(response, 'children')) {
            return response['children'];
          } else {
            return response['files'];
          }
        }),
        map((folderContent: Array<OctoprintFile & OctoprintFolder>) => {
          const directory: Directory = { files: [], folders: [] };

          folderContent.forEach(fileOrFolder => {
            if (fileOrFolder.type === 'folder') {
              directory.folders.push({
                origin: fileOrFolder.origin,
                path: '/' + fileOrFolder.origin + '/' + fileOrFolder.path,
                name: fileOrFolder.display,
                size: this.formatSize(fileOrFolder.size),
              } as Folder);
            }

            if (fileOrFolder.typePath.includes('gcode')) {
              directory.files.push({
                origin: fileOrFolder.origin,
                path: '/' + fileOrFolder.origin + '/' + fileOrFolder.path,
                name: fileOrFolder.display,
                date:
                  fileOrFolder.date != null
                    ? this.conversionService.convertDateToString(new Date(fileOrFolder.date))
                    : undefined,
                size: this.formatSize(fileOrFolder.size),
                ...(fileOrFolder.gcodeAnalysis
                  ? {
                      successful:
                        fileOrFolder.prints != null
                          ? fileOrFolder.prints.last.success
                            ? 'files__object--success'
                            : 'files__object--failed'
                          : 'files__object--unknown',
                      thumbnail$: this.getThumbnailUrl(fileOrFolder, { small: true }),
                      printTime: this.conversionService.convertSecondsToHours(
                        fileOrFolder.gcodeAnalysis.estimatedPrintTime,
                      ),
                      filamentWeight: this.conversionService.convertFilamentLengthToWeight(
                        _.sumBy(_.values(fileOrFolder.gcodeAnalysis.filament), tool => tool.length),
                      ),
                    }
                  : {}),
              } as File);
            }
          });

          return directory;
        }),
        map((directory: Directory) => {
          if (folderPath === '/') {
            const fileList = _.concat(directory.files, directory.folders);
            // OctoPrint 2.0 renamed the printer's SD card storage from "sdcard" to "printer"
            const sdCardOrigin = fileList.some(fileOrFolder => fileOrFolder.origin === 'printer')
              ? 'printer'
              : 'sdcard';
            const localCount = _.sumBy(fileList, (fileOrFolder: File & Folder) =>
              fileOrFolder.origin === 'local' ? 1 : 0,
            );
            const sdCardCount = _.sumBy(fileList, (fileOrFolder: File & Folder) =>
              fileOrFolder.origin === sdCardOrigin ? 1 : 0,
            );

            if (localCount > 0 && sdCardCount > 0) {
              directory.folders = [
                {
                  origin: 'local',
                  path: '/local',
                  name: $localize`:@@local:local`,
                  size: undefined,
                },
                {
                  origin: sdCardOrigin,
                  path: '/' + sdCardOrigin,
                  name: $localize`:@@sdcard:sdcard`,
                  size: undefined,
                },
              ];
              directory.files = [];
            }
          }

          return directory;
        }),
      );
  }

  public getFile(filePath: string): Observable<File> {
    return this.http
      .get(this.configService.getApiURL('files' + encodeURIComponent(filePath)), this.configService.getHTTPHeaders())
      .pipe(
        map((file: OctoprintFile): File => {
          return {
            origin: file.origin,
            path: '/' + file.origin + '/' + file.path,
            name: file.name,
            date:
              file.date != null ? this.conversionService.convertDateToString(new Date(file.date * 1000)) : undefined,
            size: this.formatSize(file.size),
            thumbnail$: this.getThumbnailUrl(file),
            ...(file.gcodeAnalysis
              ? {
                  printTime: this.conversionService.convertSecondsToHours(file.gcodeAnalysis.estimatedPrintTime),
                  filamentWeight: this.conversionService.convertFilamentLengthToWeight(
                    _.sumBy(_.values(file.gcodeAnalysis.filament), tool => tool.length),
                  ),
                }
              : {}),
          } as File;
        }),
      );
  }

  // OctoPrint 2.0 reports no size or date for files on the printer's storage
  private formatSize(bytes: number): string | undefined {
    return bytes != null ? this.conversionService.convertByteToMegabyte(bytes) : undefined;
  }

  public getThumbnail(filePath: string): Observable<string> {
    return this.http
      .get<OctoprintFile>(
        this.configService.getApiURL('files' + encodeURIComponent(filePath)),
        this.configService.getHTTPHeaders(),
      )
      .pipe(switchMap(file => this.getThumbnailUrl(file)));
  }

  private getThumbnailBlobUrl(filePath: string): Observable<string> {
    const blobUrl$ = this.http.get(filePath, { responseType: 'blob', ...this.configService.getHTTPHeaders() }).pipe(
      map(blob => {
        return URL.createObjectURL(blob);
      }),
    );
    return blobUrl$;
  }

  public getThumbnailUrl(file: OctoprintFile, options: { small?: boolean } = { small: false }): Observable<string> {
    if (options.small && file.refs.thumbnail_32x32) {
      return this.getThumbnailBlobUrl(file.refs.thumbnail_32x32);
    } else if (file.refs.thumbnail) {
      return this.getThumbnailBlobUrl(file.refs.thumbnail);
    } else if (file.thumbnail) {
      return this.getThumbnailBlobUrl(this.configService.getApiURL(file.thumbnail, false));
    } else {
      return of('assets/object.svg');
    }
  }

  public loadFile(filePath: string): void {
    const payload: FileCommand = {
      command: 'select',
      print: false,
    };

    this.http
      .post(
        this.configService.getApiURL('files' + encodeURIComponent(filePath)),
        payload,
        this.configService.getHTTPHeaders(),
      )
      .pipe(
        catchError(error => {
          this.notificationService.error($localize`:@@files-error-file:Can't load file!`, error.message);
          return of(null);
        }),
      )
      .subscribe();
  }

  public printFile(filePath: string): void {
    const payload: FileCommand = {
      command: 'select',
      print: true,
    };

    this.http
      .post(
        this.configService.getApiURL('files' + encodeURIComponent(filePath)),
        payload,
        this.configService.getHTTPHeaders(),
      )
      .pipe(
        catchError(error => {
          this.notificationService.error($localize`:@@files-error-print:Can't start print!`, error.message);
          return of(null);
        }),
      )
      .subscribe();
  }

  public deleteFile(filePath: string): void {
    this.http
      .delete(this.configService.getApiURL('files' + encodeURIComponent(filePath)), this.configService.getHTTPHeaders())
      .pipe(
        catchError(error => {
          this.notificationService.error($localize`:@@files-error-delete:Can't delete file!`, error.message);
          return of(null);
        }),
      )
      .subscribe();
  }

  public setLoadedFile(value: boolean): void {
    this.loadedFile = value;
  }

  public getLoadedFile(): boolean {
    return this.loadedFile;
  }
}
