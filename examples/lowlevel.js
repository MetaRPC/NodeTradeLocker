// The generated gRPC client without the three layers: node examples/lowlevel.js   (needs no account)
const grpc = require('@grpc/grpc-js');
const { grpcPb, pb } = require('../src/index.js');

const client = new grpcPb.CapabilitiesClient('tl.mrpc.pro:443', grpc.credentials.createSsl());
const metadata = new grpc.Metadata();
metadata.set('apikey', process.env.MRPC_API_KEY || 'TRIAL');
client.getCapabilities(new pb.Empty(), metadata, { deadline: Date.now() + 30_000 }, (error, reply) => {
  if (error) console.error(error.details);
  else console.log(reply.getProvider(), reply.getEnvironment(), reply.getOrderTypesList());
  client.close();
});
