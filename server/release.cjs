'use strict';
const version=require('../package.json').version;
module.exports=Object.freeze({version,displayVersion:version,frontendRevision:'4.9.2-ui2',requiredMigration:'237_v492_authorized_loading_cancellation.sql'});
